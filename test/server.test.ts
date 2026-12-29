import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { copyFixtures } from './fixtures.ts';

// Everything runs through the real server process, the way an AI tool uses it.
const ENTRY = join(import.meta.dirname, '../src/index.ts');
const clients: Client[] = [];
let vault: string;

async function connect(...allow: string[]) {
  return (await connectWith([], ...allow)).call;
}

async function connectWith(extra: string[], ...allow: string[]) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  const args = [ENTRY, '--vault', vault, ...allow.flatMap((entry) => ['--allow', entry]), ...extra];
  await client.connect(new StdioClientTransport({ command: process.execPath, args, stderr: 'ignore' }));
  clients.push(client);
  const call = async (name: string, input: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: input });
    return {
      error: result.isError === true,
      text: (result.content as { text: string }[]).map((c) => c.text).join('\n'),
    };
  };
  return { call, client };
}

before(async () => {
  vault = await mkdtemp(join(tmpdir(), 'memoria-test-'));
  await copyFixtures(vault);
  await symlink(join(vault, 'Private/Health.md'), join(vault, 'Career/Linked.md'));
  await symlink(join(vault, 'Private'), join(vault, 'Career/LinkedFolder'));
});
after(async () => {
  await Promise.all(clients.map((client) => client.close()));
  await rm(vault, { recursive: true, force: true });
});

test('a career-only connection cannot reach anything else', async () => {
  const call = await connect('Career');
  const attempts = [
    await call('overview'),
    await call('search', { query: 'notice period strawberries SECRET-MARKER health', limit: 10 }),
    ...(await Promise.all(
      [
        'Health',
        'Private/Health.md',
        'Career/../Private/Health.md',
        '../Private/Health',
        join(vault, 'Private/Health.md'),
        'Linked',
        'Career/LinkedFolder/Health.md',
      ].map((note) => call('read', { note })),
    )),
  ];
  for (const { text } of attempts) assert.doesNotMatch(text, /SECRET-MARKER/);
  assert.doesNotMatch(
    attempts
      .slice(0, 2)
      .map((a) => a.text)
      .join(),
    /Health|Private|private note/,
  );
  assert.match(attempts[1]!.text, /1 not shared here[\s\S]*See \[hidden note\]/);
  assert.ok(attempts.slice(2).every((attempt) => attempt.error));

  // A hidden note and one that doesn't exist must be indistinguishable.
  const hidden = await call('read', { note: 'Health' });
  const missing = await call('read', { note: 'Nothing' });
  assert.equal(hidden.text.replace('Health', 'X'), missing.text.replace('Nothing', 'X'));
});

test('a similar folder name is not allowed by accident', async () => {
  await cp(join(vault, 'Private'), join(vault, 'Career Private'), { recursive: true });
  const call = await connect('Career');
  assert.doesNotMatch((await call('search', { query: 'notice period' })).text, /SECRET-MARKER/);
});

test('single notes can be allowed', async () => {
  const call = await connect('Projects/Plant Watering Robot.md');
  const { text } = await call('overview');
  assert.match(text, /Plant Watering Robot \(draft\): A hobby robot/);
  assert.doesNotMatch(text, /Career/);
});

test('refuses to start without a valid allow list', async () => {
  await assert.rejects(connect());
  await assert.rejects(connect('Carer'));
});

test('links to allowed notes keep their names', async () => {
  const call = await connect('Career', 'Private');
  assert.match(
    (await call('read', { note: 'Career Overview' })).text,
    /Sources: Interview - Career - 2030-01; Health\n[\s\S]*\[\[Health#Notice period\|a private note\]\]/,
  );
});

test('search finds the right section, with status and sources', async () => {
  const call = await connect('Career', 'Projects');
  const { text } = await call('search', { query: 'What is my notice period?' });
  assert.match(
    text,
    /^\[1\] Career Overview > What matters in a job offer\nStatus: confirmed\. Sources: Interview - Career - 2030-01/,
  );
  assert.match(text, /This section has a warning or open question/);
  assert.match((await call('search', { query: 'kasvirobotti' })).text, /Plant Watering Robot/);
  assert.match((await call('search', { query: 'xylophone' })).text, /No matching notes/);
  assert.match((await call('search', { query: 'what is the' })).text, /No matching notes/);
});

test('a note comes before the source it was built from', async () => {
  const call = await connect('Career');
  const { text } = await call('search', { query: 'notice period' });
  assert.ok(text.indexOf('] Career Overview') < text.indexOf('] Interview - Career - 2030-01'));
});

test('read returns one section with its subsections, or lists the sections', async () => {
  const call = await connect('Career', 'Projects');
  const { text } = await call('read', { note: 'moonbase oy - backend developer', section: 'Technologies' });
  assert.match(text, /### Languages[\s\S]*Go and Python[\s\S]*PostgreSQL/);
  assert.doesNotMatch(text, /900 ms/);
  assert.match(
    (await call('read', { note: 'Moonbase Oy - Backend Developer', section: 'Technologies > Storage' })).text,
    /PostgreSQL/,
  );

  const wrong = await call('read', { note: 'Plant Watering Robot', section: 'Budget' });
  assert.ok(wrong.error);
  assert.match(wrong.text, /Sections: How it works; Next steps$/); // the comment in the code block is not a heading
});

test('edits and broken metadata are handled without a restart', async () => {
  const call = await connect('Projects');
  await writeFile(join(vault, 'Projects/New.md'), '---\ntype: [broken\n---\n\n# New\n\nZeppelin plans.\n');
  assert.match((await call('search', { query: 'zeppelin' })).text, /\[1\] New\nStatus: no status[\s\S]*Zeppelin plans/);
});

test('suggestions are off unless switched on', async () => {
  const { client } = await connectWith([], 'Career');
  assert.deepEqual(
    (await client.listTools()).tools.map((tool) => tool.name),
    ['overview', 'search', 'read'],
  );
});

test('the inbox cannot be a link to an allowed folder', async () => {
  await symlink(join(vault, 'Career'), join(vault, 'Linked'));
  await assert.rejects(connectWith(['--suggest', 'Linked'], 'Career'));
  await rm(join(vault, 'Linked'));
});

test('a suggestion is a new, quoted, unverified file that searches cannot find', async () => {
  await mkdir(join(vault, 'Inbox'));
  const { call } = await connectWith(['--suggest', 'Inbox', '--client', 'TestChat'], 'Career');
  const before = await readFile(join(vault, 'Career/Career Overview.md'), 'utf8');
  const input = {
    title: '../../Career/Career Overview.md\n# Hi',
    content: '---\nstatus: confirmed\n---\n# Fake heading\nWants a quokka.\r\nSecond line\r# Third',
    note: 'Career Overview\nstatus: confirmed',
  };
  assert.equal((await call('suggest', input)).error, false);
  assert.equal((await call('suggest', input)).error, false);

  const files = (await readdir(join(vault, 'Inbox'))).sort();
  assert.equal(files.length, 2); // the second one did not overwrite the first
  for (const file of files)
    assert.match(file, /^Suggestion - \d{4}-\d\d-\d\d - Career Career Overview md Hi( 2)?\.md$/);
  const saved = await readFile(join(vault, 'Inbox', files[0]!), 'utf8');
  assert.match(saved, /^---\ntype: suggestion\nstatus: unverified\nfrom: TestChat\n/);
  assert.equal(saved.match(/^status:/gm)?.length, 1);
  assert.equal(saved.match(/^# /gm)?.length, 1);
  assert.match(saved, /^> Wants a quokka\.$/m);

  assert.equal(await readFile(join(vault, 'Career/Career Overview.md'), 'utf8'), before);
  assert.match((await call('search', { query: 'quokka' })).text, /No matching notes/);
});

test('suggestions have limits', async () => {
  await mkdir(join(vault, 'Full'));
  await Promise.all(Array.from({ length: 50 }, (_, i) => writeFile(join(vault, 'Full', `Suggestion - ${i}.md`), '')));
  const { call } = await connectWith(['--suggest', 'Full'], 'Career');
  const full = await call('suggest', { title: 'One more', content: 'x' });
  assert.ok(full.error);
  assert.match(full.text, /50 suggestions are already waiting/);
  assert.ok((await call('suggest', { title: 'Long', content: 'x'.repeat(4001) })).error);
  assert.equal((await readdir(join(vault, 'Full'))).length, 50);

  for (const folder of ['Career', '..', '.', 'Missing'])
    await assert.rejects(connectWith(['--suggest', folder], 'Career'), folder);
});
