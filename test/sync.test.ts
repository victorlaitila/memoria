import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ChangeError } from '../src/changes.ts';
import { DiskFiles, isNotePath } from '../src/files.ts';
import { GitHistory } from '../src/history.ts';
import { hash } from '../src/hash.ts';
import { Sync, type Keep } from '../src/sync.ts';
import { sqlStore } from './sql.ts';

const folders: string[] = [];
after(() => Promise.all(folders.map((folder) => rm(folder, { recursive: true }))));

async function start(notes: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'memoria-sync-'));
  folders.push(root);
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  const mac = new DiskFiles(root);
  const online = sqlStore();
  for (const [path, text] of Object.entries(notes)) await mac.write(path, text);
  const history = new GitHistory(root);
  const make = () => new Sync(mac, history, online, join(root, '.memoria/sync.json'));
  let sync = make();
  const put = async (path: string, text: string | null) => {
    const now = (await online.contents([path]))[path];
    await online.apply([{ path, before: now === undefined ? null : hash(now), content: text }]);
  };
  const run = async () => {
    await sync.run((work) => work());
    return sync.status();
  };
  const all = async (side: typeof mac | typeof online) =>
    Object.fromEntries(await Promise.all((await side.list()).map(async (path) => [path, await side.read(path)])));
  const same = async (expected: Record<string, string>) => {
    assert.deepEqual(await all(mac), expected);
    assert.deepEqual(await all(online), expected);
  };
  const choose = async (keep: Keep) => {
    await sync.resolve(sync.status().clashes, keep);
    return run();
  };
  return { root, mac, online, put, run, all, same, choose, restart: () => (sync = make()), sync: () => sync };
}

const ten = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`Notes/${i}.md`, `Note ${i}`]));

test('the first sync copies everything, and later ones only what changed', async () => {
  const { mac, put, run, same } = await start({ 'A/one.md': 'one', 'two.md': 'two' });
  assert.equal((await run()).problem, undefined);
  await same({ 'A/one.md': 'one', 'two.md': 'two' });
  await mac.write('A/one.md', 'one, from the Mac');
  await mac.write('A/new.md', 'new');
  await put('two.md', 'two, from online');
  await put('B/other.md', 'other');
  await run();
  await same({
    'A/one.md': 'one, from the Mac',
    'A/new.md': 'new',
    'two.md': 'two, from online',
    'B/other.md': 'other',
  });
  await mac.remove('A/new.md');
  await put('two.md', null);
  await run();
  await same({ 'A/one.md': 'one, from the Mac', 'B/other.md': 'other' });
});

test('an empty Mac folder is filled, but two different vaults are never mixed', async () => {
  const empty = await start();
  await empty.put('a.md', 'a');
  await empty.run();
  await empty.same({ 'a.md': 'a' });

  const { put, run, all, mac, online } = await start({ 'a.md': 'mine' });
  await put('b.md', 'other');
  assert.match((await run()).problem!, /never been synced/);
  assert.deepEqual([await all(mac), await all(online)], [{ 'a.md': 'mine' }, { 'b.md': 'other' }]);
});

test('changes to different parts of a note are combined, with the later date', async () => {
  const note = (date: string, first: string, last: string) =>
    `---\ntype: x\nupdated: ${date}\ntags: []\n---\n\n# N\n\n${first}\n\nmiddle\n\n${last}\n`;
  const { mac, put, run, same } = await start({ 'n.md': note('2030-01-01', 'a', 'z') });
  await run();
  await mac.write('n.md', note('2030-01-02', 'A', 'z'));
  await put('n.md', note('2030-01-03', 'a', 'Z'));
  assert.deepEqual((await run()).clashes, []);
  await same({ 'n.md': note('2030-01-03', 'A', 'Z') });
});

for (const keep of ['mac', 'online'] as const) {
  test(`when both sides changed the same text, nothing happens until the user chooses (${keep})`, async () => {
    const { mac, online, put, run, all, same, choose, restart, sync } = await start({
      'n.md': 'old',
      'gone.md': 'old',
      'other.md': 'x',
    });
    await run();
    await mac.write('n.md', 'mac');
    await put('n.md', 'online');
    await mac.remove('gone.md');
    await put('gone.md', 'changed online');
    await mac.write('other.md', 'y');
    for (let i = 0; i < 2; i++)
      assert.deepEqual(
        (await run()).clashes.map((clash) => clash.path),
        ['gone.md', 'n.md'],
      );
    assert.deepEqual(await all(mac), { 'n.md': 'mac', 'other.md': 'y' });
    assert.deepEqual(await all(online), { 'gone.md': 'changed online', 'n.md': 'online', 'other.md': 'y' });

    // A choice made for an older version doesn't count.
    const old = sync().status().clashes;
    await mac.write('n.md', 'mac again');
    await sync().resolve(old, keep);
    restart();
    assert.deepEqual(
      (await run()).clashes.map((clash) => clash.path),
      ['n.md'],
    );
    await assert.rejects(sync().resolve(old, keep), ChangeError);
    assert.deepEqual((await choose(keep)).clashes, []);
    await same(
      keep === 'mac'
        ? { 'n.md': 'mac again', 'other.md': 'y' }
        : { 'gone.md': 'changed online', 'n.md': 'online', 'other.md': 'y' },
    );
  });
}

test('many deletions at once wait for the user, but moving a folder does not', async () => {
  for (const side of ['mac', 'online'] as const) {
    const { mac, online, put, run, all, same, choose, sync } = await start(ten);
    await run();
    const [here, there] = side === 'mac' ? [mac, online] : [online, mac];
    for (const path of Object.keys(ten)) await (side === 'mac' ? mac.remove(path) : put(path, null));
    assert.equal((await run()).clashes.length, 10);
    // Deciding some of them must not let the rest through as a small deletion.
    await sync().resolve(sync().status().clashes.slice(0, 6), side);
    assert.equal((await run()).clashes.length, 4);
    assert.equal(Object.keys(await all(there)).length, 4);
    assert.equal(Object.keys(await all(here)).length, 0);
    await choose(side === 'mac' ? 'online' : 'mac');
    await same(Object.fromEntries(Object.entries(ten).slice(6)));
  }
  const { mac, run, same } = await start(ten);
  await run();
  for (const [path, text] of Object.entries(ten)) {
    await mac.remove(path);
    await mac.write(`Moved/${path}`, text);
  }
  assert.deepEqual((await run()).clashes, []);
  await same(Object.fromEntries(Object.entries(ten).map(([path, text]) => [`Moved/${path}`, text])));
});

test('a note saved during the sync is not overwritten', async () => {
  const { mac, online, put, run, same, sync } = await start({ 'n.md': 'a\nb\nc\nd' });
  await run();
  await put('n.md', 'A\nb\nc\nd');
  const read = mac.read.bind(mac);
  let reads = 0;
  mac.read = async (path) => {
    if (++reads === 2) await mac.write('n.md', 'a\nb\nc\nD');
    return read(path);
  };
  await sync().run((work) => work());
  assert.equal(await read('n.md'), 'a\nb\nc\nD');
  assert.equal(await online.read('n.md'), 'A\nb\nc\nd');
  await run();
  await same({ 'n.md': 'A\nb\nc\nD' });
});

test('a damaged sync file stops the sync, and what the sync replaced is in the history', async () => {
  const { root, mac, put, run, all } = await start({ 'n.md': 'old' });
  await run();
  await mac.write('m.md', 'mine');
  await put('n.md', null);
  await run();
  assert.equal(execFileSync('git', ['show', 'HEAD~1:n.md'], { cwd: root, encoding: 'utf8' }), 'old');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }), '');
  await writeFile(join(root, '.memoria/sync.json'), '{');
  await put('m.md', null);
  assert.match((await run()).problem!, /failed/);
  assert.deepEqual(await all(mac), { 'm.md': 'mine' });
});

test('only paths of notes are accepted from the other side', async () => {
  for (const path of [
    '../x.md',
    'a/../../x.md',
    '/x.md',
    '.git/x.md',
    'a/.hidden.md',
    'x.txt',
    'a\\..\\x.md',
    '.md',
    'a//b.md',
    '',
  ])
    assert.equal(isNotePath(path), false, path);
  assert.ok(isNotePath('02-Projects/Memoria - Plan (v1).md'));
  const { online, mac } = await start();
  await assert.rejects(online.apply([{ path: '../x.md', before: null, content: 'x' }]));
  await assert.rejects(mac.write('../x.md', 'x'));
});

test('random changes and interruptions never lose a line without asking', async () => {
  let seed = 7;
  const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
  const { mac, online, put, run, all, choose, restart } = await start(
    Object.fromEntries(
      Array.from({ length: 6 }, (_, i) => [
        `${i}.md`,
        Array.from({ length: 12 }, (_, line) => `line ${line}`).join('\n'),
      ]),
    ),
  );
  await run();
  const apply = online.apply.bind(online);
  const write = mac.write.bind(mac);
  let asked = 0;
  for (let round = 0; round < 60; round++) {
    const added: string[] = [];
    for (let i = random(4); i >= 0; i--) {
      const side = random(2) ? mac : online;
      const path = `${random(3)}.md`;
      const now = (await all(side))[path];
      if (now === undefined) continue;
      const lines = now.split('\n');
      const text = `round ${round} edit ${i}`;
      lines.splice(random(5) * 3, 0, text);
      added.push(text);
      if (side === mac) await write(path, lines.join('\n'));
      else await put(path, lines.join('\n'));
    }
    // Sometimes the connection breaks after the online version has saved, or the Mac fails to write.
    const failure = random(4);
    if (failure === 0)
      online.apply = async (changes) => {
        await apply(changes);
        throw new ChangeError('lost');
      };
    if (failure === 1)
      mac.write = async () => {
        throw new Error('disk full');
      };
    await run();
    online.apply = apply;
    mac.write = write;
    if (failure < 2) restart();
    const { clashes } = await run();
    const texts = Object.values({ ...(await all(mac)) })
      .concat(Object.values(await all(online)))
      .join('\n');
    for (const text of added) assert.ok(texts.includes(text), `lost: ${text}`);
    if (clashes.length) {
      asked++;
      await choose(random(2) ? 'mac' : 'online');
    }
    assert.deepEqual(await all(mac), await all(online));
  }
  assert.ok(asked > 5 && asked < 55, `asked ${asked} times`); // both outcomes were really tested
});
