import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { HistoryItem } from '../src/history.ts';
import { compare } from '../src/diff.ts';
import type { Preview, Waiting } from '../src/review.ts';
import { copyFixtures } from './fixtures.ts';

type State = { problems: { path: string; text: string }[]; waiting: Waiting[]; history: HistoryItem[]; error?: string };
const SRC = join(import.meta.dirname, '../src');
const ROBOT = 'Projects/Plant Watering Robot.md';
let vault: string;
let base: string;
let dashboard: ChildProcess;
let chat: Client;

const note = (path = ROBOT) => readFile(join(vault, path), 'utf8');
const git = (...args: string[]) => execFileSync('git', args, { cwd: vault, encoding: 'utf8' });
const state = async () => (await (await fetch(`${base}/api/state`)).json()) as State;
const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Preview & { error?: string } };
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
  return post('/api/approve', { id, changes, version: preview!.version });
}

before(async () => {
  vault = await mkdtemp(join(tmpdir(), 'memoria-dashboard-'));
  await copyFixtures(vault);
  await mkdir(join(vault, 'Inbox'), { recursive: true });
  await writeFile(join(vault, '.gitignore'), 'Inbox/Suggestion - *\n');
  await writeFile(
    join(vault, ROBOT),
    '---\ntype: project\nstatus: confirmed\nupdated: 2030-01-01\nsources:\n  - "[[Old Source]]"\n---\n\n# Plant Watering Robot\n\n## Parts\n\n- One pump\n- One sensor\n\n## Plans\n\nSell it. See [[Health]].\n',
  );
  execFileSync('git', ['init', '--quiet'], { cwd: vault });
  const args = ['--vault', vault, '--allow', 'Projects', '--allow', 'Career'];
  dashboard = spawn(process.execPath, [join(SRC, 'dashboard.ts'), ...args, '--inbox', 'Inbox', '--port', '0'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  base = await new Promise((resolve, reject) => {
    let log = '';
    dashboard.stderr!.on('data', (chunk) => {
      const url = /http:\/\/localhost:\d+/.exec((log += chunk))?.[0];
      if (url) resolve(url);
    });
    dashboard.on('exit', () => reject(new Error(log)));
  });
  chat = new Client({ name: 'test', version: '1.0.0' });
  await chat.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(SRC, 'index.ts'), ...args, '--suggest', 'Inbox', '--client', 'ChatGPT'],
      stderr: 'ignore',
    }),
  );
});
after(async () => {
  await chat.close();
  dashboard.kill();
  await rm(vault, { recursive: true, force: true });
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
  const seen = (await post('/api/change', { id: history[0]!.id })).body.notes[0]!;
  assert.ok(seen.path === ROBOT && seen.rows.some((row) => row.kind === 'add'));
  for (const id of ['HEAD', git('rev-parse', 'HEAD~1').trim(), '--help'])
    assert.equal((await post('/api/change', { id })).status, 409);
  assert.equal((await post('/api/undo', { id: history[0]!.id })).status, 200);
  assert.equal(await note(), original);
  assert.equal((await state()).history[0]!.undone, true);
  assert.equal((await post('/api/undo', { id: history[0]!.id })).status, 409);
});

test('edits made in Obsidian are kept apart from approvals and survive an undo', async () => {
  await writeFile(join(vault, ROBOT), (await note()).replace('Sell it.', 'Sell it soon.'));
  await suggest('Hose', [add('- One hose')]);
  await approve('Hose');
  assert.doesNotMatch(git('show', 'HEAD'), /soon/);
  await post('/api/undo', { id: (await state()).history[0]!.id });
  assert.match(await note(), /Sell it soon/);
  assert.doesNotMatch(await note(), /hose/);
});

test('approval stops if the note changed after it was shown', async () => {
  await suggest('Two pumps', [replace('- One pump', '- Two pumps')]);
  const { id, changes, preview, checked } = await waiting('Two pumps');
  assert.deepEqual(checked, [{ place: 'Plant Watering Robot > Parts', line: '- One sensor' }]);
  const edited = (await note()).replace('One sensor', 'Three sensors');
  await writeFile(join(vault, ROBOT), edited);
  assert.equal((await post('/api/approve', { id, changes, version: preview!.version })).status, 409);
  assert.equal(await note(), edited);

  await writeFile(join(vault, ROBOT), edited.replace('- One pump', '- No pump'));
  assert.match((await waiting('Two pumps')).problem!, /not in/);
  await writeFile(join(vault, ROBOT), edited);
  await post('/api/reject', { id });
});

test('the user can change a suggestion before approving, or write one from plain text', async () => {
  await suggest('Colour');
  const { id, preview } = await waiting('Colour');
  assert.equal(preview, undefined);
  const changes = [add('The robot is green.', 'Plans')];
  const shown = await post('/api/preview', { id, changes });
  assert.equal(
    (await post('/api/approve', { id, changes: [add('The robot is red.', 'Plans')], version: shown.body.version }))
      .status,
    409,
  );
  assert.equal((await post('/api/approve', { id, changes, version: shown.body.version })).status, 200);
  assert.match(await note(), /\]\]\.\n\nThe robot is green\.\n$/);
});

test('rejecting removes the suggestion and leaves no copy in the history', async () => {
  await suggest('Bad idea', [add('- One laser')]);
  await suggest('Good idea', [add('- One light')]);
  await approve('Good idea');
  assert.equal((await post('/api/reject', { id: (await waiting('Bad idea')).id })).status, 200);
  assert.ok(!(await readdir(join(vault, 'Inbox'))).some((name) => name.includes('Bad idea')));
  assert.doesNotMatch(git('log', '--all', '-p'), /laser/);
});

test('a chat gets a clear error for a change that does not fit, and nothing is saved', async () => {
  const before = await readdir(join(vault, 'Inbox'));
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
  assert.deepEqual(await readdir(join(vault, 'Inbox')), before);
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
  await post('/api/undo', { id: (await state()).history[0]!.id });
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
  const read = async (path: string) => post('/api/note', { path });
  assert.match(((await read('Private/Health.md')).body as unknown as { text: string }).text, /strawberries/);
  assert.doesNotMatch(JSON.stringify((await read('Career/Career Overview.md')).body), /hidden note/);
  for (const path of ['../outside.md', 'Inbox/x.md', '.git/config', `Inbox/${(await state()).waiting[0]?.id}`])
    assert.equal((await read(path)).status, 409);
  assert.equal(
    ((await post('/api/search', { query: 'strawberries' })).body as unknown as { path: string }[])[0]!.path,
    'Private/Health.md',
  );

  await suggest('Allergy');
  const { id } = await waiting('Allergy');
  const refused = await post('/api/preview', {
    id,
    changes: [{ action: 'add', note: 'Health', section: 'Notice period', text: 'x' }],
  });
  assert.equal(refused.status, 409);
  await post('/api/reject', { id });
  for (const file of ['', 'app.js', 'markdown.js', 'network.js', 'style.css', 'icon.svg'])
    assert.equal((await fetch(`${base}/${file}`)).status, 200);
});

test('the dashboard shows what each connection can really see and do, and when it was used', async () => {
  type Shown = { client: string; tools: string[]; used?: string; sees: string[] };
  await chat.callTool({ name: 'overview', arguments: {} });
  let shown: Shown[] = [];
  for (let i = 0; i < 50 && !shown[0]?.used; i++) {
    shown = ((await state()) as unknown as { connections: Shown[] }).connections;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.deepEqual(
    shown.map(({ client }) => client),
    ['ChatGPT'],
  );
  assert.deepEqual(
    shown[0]!.tools,
    (await chat.listTools()).tools.map(({ name }) => name),
  );
  assert.ok(Date.now() - Date.parse(shown[0]!.used!) < 60_000);
  assert.ok(shown[0]!.sees.includes(ROBOT) && !shown[0]!.sees.some((path) => path.startsWith('Private/')));
  assert.doesNotMatch(git('status', '--short', '--untracked-files=all'), /\.memoria/);

  await writeFile(join(vault, '.memoria/connections/broken.json'), '{');
  assert.equal(((await state()) as unknown as { connections: Shown[] }).connections.length, 1);
});

test("the user's own edits keep the metadata, are listed and can be undone", async () => {
  type Opened = { text: string; version: string };
  const open = async (path: string) => (await post('/api/note', { path })).body as unknown as Opened;
  const save = async (path: string, text: string, version: string) =>
    (await post('/api/edit', { path, text, version })).status;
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
  assert.equal((await post('/api/undo', { id })).status, 200);
  assert.equal(await note(path), original);
});

test('other websites and made-up file names are refused', async () => {
  await suggest('Safe', [add('- One lock')]);
  const { id } = await waiting('Safe');
  assert.equal((await post('/api/reject', { id }, { origin: 'https://example.com' })).status, 403);
  assert.equal((await post('/api/reject', { id }, { 'content-type': 'text/plain' })).status, 403);
  const status = await new Promise((resolve) =>
    request(`${base}/api/state`, { headers: { host: 'example.com' } }, (r) => resolve(r.resume().statusCode)).end(),
  );
  assert.equal(status, 403);
  assert.equal((await post('/api/reject', { id: `../${ROBOT}` })).status, 409);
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
