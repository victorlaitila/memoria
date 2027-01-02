import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { answer } from '../src/api.ts';
import { compare } from '../src/diff.ts';
import { DiskFiles } from '../src/files.ts';
import { hash } from '../src/hash.ts';
import type { HistoryItem } from '../src/history.ts';
import { Review, type Preview, type Waiting } from '../src/review.ts';
import { createServer } from '../src/server.ts';
import { Inbox } from '../src/suggestions.ts';
import { Vault, WholeVault } from '../src/vault.ts';
import { FIXTURES } from './fixtures.ts';
import { sqlStore } from './sql.ts';

type State = { problems: { path: string; text: string }[]; waiting: Waiting[]; history: HistoryItem[]; error?: string };
const ROBOT = 'Projects/Plant Watering Robot.md';
const store = sqlStore();
const vault = new Vault(store, ['Projects', 'Career']);
const review = new Review(vault, new WholeVault(store, 'Inbox'), 'Inbox', store, async () => []);
const chat = new Client({ name: 'test', version: '1.0.0' });

const note = (path = ROBOT) => store.read(path);
const inbox = async () => (await store.list()).filter((path) => path.startsWith('Inbox/'));
/** An edit made on the Mac, which the sync brings. */
const write = async (content: string) => store.apply([{ path: ROBOT, before: hash(await store.read(ROBOT)), content }]);
const state = async () => (await answer(review, 'GET', 'state', '')).body as State;
const post = async (path: string, body: unknown) => {
  const result = await answer(review, 'POST', path, JSON.stringify(body));
  return { status: result.status, body: result.body as Preview & { error?: string } };
};
async function suggest(title: string, changes?: unknown[]) {
  const stillRight: string[] = [];
  for (;;) {
    const result = await chat.callTool({
      name: 'suggest',
      arguments: { title, content: `About ${title}`, stillRight, ...(changes && { changes }) },
    });
    const { text } = (result.content as { text: string }[])[0]!;
    const asked = text.startsWith('Not saved yet') ? [...text.matchAll(/^\[(\w+)\] /gm)].map((match) => match[1]!) : [];
    if (!asked.length) return { error: result.isError === true, text };
    assert.ok(!asked.some((id) => stillRight.includes(id)), text); // the same line is never asked about twice
    stillRight.push(...asked);
  }
}
const waiting = async (title: string) => (await state()).waiting.find((item) => item.title === title)!;
async function approve(title: string) {
  const { id, changes, preview } = await waiting(title);
  return post('approve', { id, changes, version: preview!.version });
}

before(async () => {
  const demo = new DiskFiles(FIXTURES);
  for (const path of await demo.list()) if (path !== ROBOT) await store.create(path, await demo.read(path));
  await store.create(
    ROBOT,
    '---\ntype: project\nstatus: confirmed\nupdated: 2030-01-01\nsources:\n  - "[[Old Source]]"\n---\n\n# Plant Watering Robot\n\n## Parts\n\n- One pump\n- One sensor\n\n## Plans\n\nSell it. See [[Health]].\n',
  );
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  await createServer(vault, new Inbox(store, 'Inbox', 'ChatGPT')).connect(theirs);
  await chat.connect(mine);
});

const add = (text: string, section = 'Parts') => ({ action: 'add', note: 'Plant Watering Robot', section, text });
const replace = (replaces: string, text: string) => ({
  action: 'replace',
  note: 'Plant Watering Robot',
  replaces,
  text,
});

test('the dashboard lists problems in the structure of the notes', async () => {
  const { problems } = await state();
  assert.ok(problems.some(({ path, text }) => path === ROBOT && text.includes('"Old Source"')));
});

test('approving saves exactly what was shown, and undo restores it', async () => {
  const original = await note();
  assert.equal((await suggest('Battery', [add('- One battery')])).error, false);
  assert.equal(await note(), original, 'a suggestion alone changes nothing');

  const { preview } = await waiting('Battery');
  assert.deepEqual(
    preview!.notes[0]!.rows.filter((row) => row.kind !== 'same' && row.kind !== 'gap'),
    [{ kind: 'add', text: '- One battery' }],
  );
  assert.equal((await approve('Battery')).status, 200);
  const changed = await note();
  assert.match(changed, /- One sensor\n- One battery\n\n## Plans/);
  assert.match(
    changed,
    /sources:\n  - "Suggestion from ChatGPT, \d{4}-\d\d-\d\d, approved by the user"\n  - "\[\[Old Source\]\]"/,
  );
  assert.doesNotMatch(changed, /updated: 2030-01-01/);
  assert.equal(await waiting('Battery'), undefined);

  const { history } = await state();
  assert.deepEqual([history[0]!.title, history[0]!.from, history[0]!.undone], ['Battery', 'ChatGPT', false]);
  assert.deepEqual(history[0]!.paths, [ROBOT]);
  const seen = (await post('change', { id: history[0]!.id })).body.notes[0]!;
  assert.ok(seen.path === ROBOT && seen.rows.some((row) => row.kind === 'add'));
  for (const id of ['made-up', '']) assert.equal((await post('change', { id })).status, 409);
  assert.equal((await post('undo', { id: history[0]!.id })).status, 200);
  assert.equal(await note(), original);
  assert.equal((await state()).history[0]!.undone, true);
  assert.equal((await post('undo', { id: history[0]!.id })).status, 409);
});

test('edits made on the Mac survive an undo', async () => {
  await write((await note()).replace('Sell it.', 'Sell it soon.'));
  await suggest('Hose', [add('- One hose')]);
  await approve('Hose');
  await post('undo', { id: (await state()).history[0]!.id });
  assert.match(await note(), /Sell it soon/);
  assert.doesNotMatch(await note(), /hose/);
});

test('approval stops if the note changed after it was shown', async () => {
  await suggest('Two pumps', [replace('- One pump', '- Two pumps')]);
  const { id, changes, preview, checked } = await waiting('Two pumps');
  assert.deepEqual(checked, [{ place: 'Plant Watering Robot > Parts', line: '- One sensor' }]);
  const edited = (await note()).replace('One sensor', 'Three sensors');
  await write(edited);
  assert.equal((await post('approve', { id, changes, version: preview!.version })).status, 409);
  assert.equal(await note(), edited);

  await write(edited.replace('- One pump', '- No pump'));
  assert.match((await waiting('Two pumps')).problem!, /no longer fits/);
  await write(edited);
  await post('reject', { id });
});

test('the user can change a suggestion before approving, or write one from plain text', async () => {
  await suggest('Colour');
  const { id, preview } = await waiting('Colour');
  assert.equal(preview, undefined);
  const changes = [add('The robot is green.', 'Plans')];
  const shown = await post('preview', { id, changes });
  assert.equal(
    (await post('approve', { id, changes: [add('The robot is red.', 'Plans')], version: shown.body.version })).status,
    409,
  );
  assert.equal((await post('approve', { id, changes, version: shown.body.version })).status, 200);
  assert.match(await note(), /\]\]\.\n\nThe robot is green\.\n$/);
});

test('rejecting removes the suggestion and leaves no copy in the history', async () => {
  await suggest('Bad idea', [add('- One laser')]);
  await suggest('Good idea', [add('- One light')]);
  await approve('Good idea');
  assert.equal((await post('reject', { id: (await waiting('Bad idea')).id })).status, 200);
  assert.ok(!(await inbox()).some((name) => name.includes('Bad idea')));
  const { history } = await state();
  const changes = await Promise.all(history.map(({ id }) => post('change', { id })));
  assert.doesNotMatch(JSON.stringify([history, changes]), /laser/);
});

test('a chat gets a clear error for a change that does not fit, and nothing is saved', async () => {
  const before = await inbox();
  const cases: [unknown[], RegExp][] = [
    [[add('- x', 'Nowhere')], /Sections: Parts; Plans/],
    [[replace('- Nine pumps', '- x')], /not in/],
    [[replace('- One', '- x')], /not in|appears/],
    [[add('## New heading')], /headings/],
    [[{ ...add('- x'), note: 'Health' }], /No note called/],
    [[{ ...add('- x'), note: '../Private/Health.md' }], /No note called/],
    // Neither may reveal that the note links to the hidden note "Health", also not after another change.
    [[replace('See [[Health]].', 'x')], /not in/],
    [[add('- x'), replace('See [[Health]].', 'x')], /not in/],
  ];
  for (const [changes, message] of cases) {
    const result = await suggest('Wrong', changes);
    assert.ok(result.error, JSON.stringify(changes));
    assert.match(result.text, message);
  }
  assert.deepEqual(await inbox(), before);
});

test('several notes change together', async () => {
  const career = 'Career/Career Overview.md';
  const original = await note(career);
  const section = (/^## (.+)$/m.exec(original) ?? [])[1]!;
  assert.equal(
    (
      await suggest('Both', [
        add('- One wheel'),
        { action: 'add', note: 'Career Overview', section, text: 'Built a robot.' },
      ])
    ).error,
    false,
  );
  assert.equal((await approve('Both')).status, 200);
  assert.match(await note(career), /Built a robot\./);
  await post('undo', { id: (await state()).history[0]!.id });
  assert.equal(await note(career), original);
  assert.doesNotMatch(await note(), /wheel/);
});

test('the dashboard can read the whole vault, but suggestions still change only the allowed notes', async () => {
  type Listed = { name: string; path: string; editable: boolean; links: string[] };
  const { notes } = (await state()) as unknown as { notes: Listed[] };
  const find = (name: string) => notes.find((n) => n.name === name)!;
  assert.deepEqual([find('Health').editable, find('Plant Watering Robot').editable], [false, true]);
  assert.deepEqual(find('Career Overview').links.toSorted(), [
    'Health',
    'Interview - Career - 2030-01',
    'Moonbase Oy - Backend Developer',
  ]);
  const read = async (path: string) => post('note', { path });
  assert.match(((await read('Private/Health.md')).body as unknown as { text: string }).text, /strawberries/);
  assert.doesNotMatch(JSON.stringify((await read('Career/Career Overview.md')).body), /hidden note/);
  for (const path of ['../outside.md', 'Inbox/x.md', '.git/config', `Inbox/${(await state()).waiting[0]?.id}`])
    assert.equal((await read(path)).status, 409);
  assert.equal(
    ((await post('search', { query: 'strawberries' })).body as unknown as { path: string }[])[0]!.path,
    'Private/Health.md',
  );

  await suggest('Allergy');
  const { id } = await waiting('Allergy');
  const refused = await post('preview', {
    id,
    changes: [{ action: 'add', note: 'Health', section: 'Notice period', text: 'x' }],
  });
  assert.equal(refused.status, 409);
  await post('reject', { id });
});

test("the user's own edits keep the metadata, are listed and can be undone", async () => {
  type Opened = { text: string; version: string };
  const open = async (path: string) => (await post('note', { path })).body as unknown as Opened;
  const save = async (path: string, text: string, version: string) =>
    (await post('edit', { path, text, version })).status;
  const path = 'Private/Health.md'; // readable and editable here, although no suggestion can reach it
  const original = await note(path);
  const { text, version } = await open(path);
  assert.ok(original.includes(text) && !text.startsWith('---'));

  assert.equal(await save(path, '  ', version), 409);
  assert.equal(await save(path, text, version), 200);
  assert.equal(await note(path), original);

  assert.equal(await save(path, `${text}\n\n## New part\n\nMore.`, version), 200);
  const today = new Date().toLocaleDateString('sv');
  assert.equal(
    await note(path),
    original.replace(/^updated:.*$/m, `updated: ${today}`).trimEnd() + '\n\n## New part\n\nMore.\n',
  );
  assert.equal(await save(path, 'Based on an old version', version), 409);
  for (const wrong of ['../x.md', '.gitignore', 'Inbox/x.md', 'New.md'])
    assert.equal(await save(wrong, 'x', version), 409);

  const { id, title, from, paths } = (await state()).history[0]!;
  assert.deepEqual([title, from, paths], ['Your edit', '', [path]]);
  assert.equal((await post('undo', { id })).status, 200);
  assert.equal(await note(path), original);
});

test('made-up file names and unknown requests are refused', async () => {
  await suggest('Safe', [add('- One lock')]);
  assert.equal((await post('reject', { id: `../${ROBOT}` })).status, 409);
  assert.equal((await post('toString', {})).status, 404);
  assert.equal((await answer(review, 'GET', 'reject', '{}')).status, 404);
  assert.ok(await waiting('Safe'));
  assert.ok(await note());
});

test('the comparison shows changes with a few lines around them', () => {
  const before = Array.from({ length: 12 }, (_, i) => `line ${i}`);
  const after = before.with(6, 'new');
  assert.deepEqual(
    compare(before.join('\n'), after.join('\n')).map((row) =>
      row.kind === 'gap' ? '…' : { same: ' ', add: '+', remove: '-' }[row.kind] + row.text,
    ),
    ['…', ' line 3', ' line 4', ' line 5', '-line 6', '+new', ' line 7', ' line 8', ' line 9', '…'],
  );
});
