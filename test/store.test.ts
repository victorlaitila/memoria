import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suite, test } from 'node:test';
import { applyChanges, type Change } from '../src/changes.ts';
import { merge } from '../src/diff.ts';
import { DiskFiles, type Files } from '../src/files.ts';
import { GitHistory, type History } from '../src/history.ts';
import { Review } from '../src/review.ts';
import { Inbox } from '../src/suggestions.ts';
import { Vault, WholeVault } from '../src/vault.ts';
import { copyFixtures, FIXTURES } from './fixtures.ts';
import { sqlStore } from './sql.ts';

const ROBOT = 'Projects/Plant Watering Robot.md';
const CAREER = 'Career/Career Overview.md';

const stores: Record<string, () => Promise<{ files: Files; history: History; close?: () => Promise<void> }>> = {
  'files and git': async () => {
    const root = await mkdtemp(join(tmpdir(), 'memoria-store-'));
    await copyFixtures(root);
    await mkdir(join(root, 'Inbox'));
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    return { files: new DiskFiles(root), history: new GitHistory(root), close: () => rm(root, { recursive: true }) };
  },
  database: async () => {
    const store = sqlStore();
    const demo = new DiskFiles(FIXTURES);
    for (const path of await demo.list()) assert.ok(await store.create(path, await demo.read(path)));
    return { files: store, history: store };
  },
};

// The Mac and the online version keep notes differently, but have to behave the same.
for (const [name, open] of Object.entries(stores)) {
  suite(name, () => {
    const add = (note: string, section: string, text: string): Change => ({ action: 'add', note, section, text });

    async function start() {
      const { files, history, close } = await open();
      const review = new Review(
        new Vault(files, ['Projects', 'Career']),
        new WholeVault(files, 'Inbox'),
        'Inbox',
        history,
        async () => [],
      );
      const inbox = new Inbox(files, 'Inbox', 'Test');
      const approve = async (changes: Change[], title = 'A change') => {
        await inbox.add({ title, content: 'Said so.', changes });
        const waiting = (await review.state()).waiting.at(-1)!;
        await review.approve(waiting.id, changes, waiting.preview!.version);
        return (await review.state()).history[0]!;
      };
      return { files, history, review, inbox, approve, close };
    }

    test('rows go in the table, and a note can get a new section', async () => {
      const { files, approve, close } = await start();
      const path = 'Projects/Areas.md';
      const table = '| Area | Note |\n| --- | --- |\n| Food | Tea |';
      await files.create(path, `# Areas\n\n## List\n\n${table}\n\nLeft out: money.\n`);
      await approve([add('Areas', 'List', '| Scents | Citrus |')]);
      assert.ok((await files.read(path)).includes(`${table}\n| Scents | Citrus |\n\nLeft out: money.`));
      await approve([add('Areas', 'List', table.replace('Food', 'Sleep'))]); // a table of its own
      assert.ok((await files.read(path)).includes(`Left out: money.\n\n${table.replace('Food', 'Sleep')}`));

      const section = (text: string): Change => ({ action: 'add', note: 'Areas', text });
      await approve([section('## Later\n\n- Travel\n\n### Trips\n\n- Rome')]);
      assert.ok((await files.read(path)).trimEnd().endsWith('\n\n## Later\n\n- Travel\n\n### Trips\n\n- Rome'));
      await approve([section('## Even later\n\n### Trips\n\n- Oslo')]); // a name that another section has inside it
      const before = await files.read(path);
      for (const [change, reason] of [
        [section('## later\n\n- Again'), /already has a section/],
        [section('# Areas\n\n- Again'), /cannot contain headings/],
        [section('## New\n\n# Big'), /cannot contain headings/],
        [section('- No heading'), /Say which section/],
        [add('Areas', 'List', '## New\n\n- In the middle'), /cannot contain headings/],
      ] as [Change, RegExp][])
        await assert.rejects(
          applyChanges(new Vault(files, ['Projects']), [change], { source: 'Test', date: '2030-01-01' }),
          reason,
        );
      assert.equal(await files.read(path), before);
      await close?.();
    });

    test('an approved suggestion changes the notes, is listed, and can be undone', async () => {
      const { files, review, approve, close } = await start();
      const before = await Promise.all([ROBOT, CAREER].map((path) => files.read(path)));
      const item = await approve(
        [
          add('Plant Watering Robot', 'Next steps', '- Paint it.'),
          add('Career Overview', 'Experience', '- Built a robot.'),
        ],
        "Robot's paint",
      );
      assert.deepEqual(
        { ...item, id: '', date: '' },
        { id: '', date: '', title: "Robot's paint", from: 'Test', paths: [CAREER, ROBOT], undone: false },
      );
      assert.match(await files.read(ROBOT), /- Paint it\./);
      const { waiting, history } = await review.state();
      assert.deepEqual([waiting.length, history.length], [0, 1]);
      const change = await review.change(item.id);
      assert.deepEqual(
        change.notes.map((n) => n.rows.filter((row) => row.kind === 'add' && row.text).map((row) => row.text)),
        [['- Built a robot.'], ['- Paint it.']],
      );

      await review.undo(item.id);
      assert.deepEqual(await Promise.all([ROBOT, CAREER].map((path) => files.read(path))), before);
      assert.equal((await review.state()).history[0]!.undone, true);
      await assert.rejects(review.undo(item.id), /no longer be undone/);
      await assert.rejects(review.change('made-up'), /no longer in the list/);
      await close?.();
    });

    test('an older change can be undone unless its text changed since', async () => {
      const { files, review, approve, close } = await start();
      const first = await approve([add('Plant Watering Robot', 'How it works', 'First text.')]);
      const second = await approve([add('Plant Watering Robot', 'Next steps', '- Second text.')]);
      await review.undo(first.id);
      const text = await files.read(ROBOT);
      assert.ok(!text.includes('First text.') && text.includes('- Second text.'));

      await approve([
        { action: 'replace', note: 'Plant Watering Robot', replaces: '- Second text.', text: '- Third text.' },
      ]);
      const now = await files.read(ROBOT);
      await assert.rejects(review.undo(second.id), /changed since then/);
      assert.equal(await files.read(ROBOT), now);
      await close?.();
    });

    test('a new note is saved with its links, and undo removes it unless it was used since', async () => {
      const { files, review, inbox, approve, close } = await start();
      const before = await files.read(CAREER);
      const create = (note: string): Change => ({
        action: 'create',
        note,
        folder: 'projects',
        text: `# ${note}\n\nA house for birds.\n\n## Plans\n\n- Paint it.`,
      });
      const item = await approve([
        create('Birdhouse'),
        add('Career Overview', 'Experience', '- Builds a [[Birdhouse]].'),
      ]);
      const path = 'Projects/Birdhouse.md';
      assert.deepEqual(item.paths, [CAREER, path]);
      const text = await files.read(path);
      assert.match(
        text,
        /^---\ntype: project\nstatus: confirmed\nsources:\n  - Suggestion from Test, [\d-]+, approved by the user\ncreated: [\d-]+\nupdated: [\d-]+\n---\n\n# Birdhouse\n\nA house for birds\.\n\n## Plans\n\n- Paint it\.\n$/,
      );
      assert.deepEqual(
        (await review.change(item.id)).notes.map((n) => [n.name, n.isNew]),
        [
          ['Career Overview', false],
          ['Birdhouse', true],
        ],
      );
      await review.undo(item.id);
      assert.ok(!(await files.list()).includes(path));
      assert.equal(await files.read(CAREER), before);

      const second = await approve([create('Birdhouse')]);
      await approve([add('Birdhouse', 'Plans', '- Sell it.')]);
      await assert.rejects(review.undo(second.id), /changed since then/);
      assert.match(await files.read(path), /- Sell it\./);

      // The other note is hidden from the AI tool, so only the user is told.
      await inbox.add({ title: 'Health', content: 'x', changes: [create('Health')] });
      const { waiting } = await review.state();
      assert.match(waiting.at(-1)!.preview!.warnings.join(), /Another note is already called "Health"/);
      await close?.();
    });

    test('a new note that cannot be saved leaves nothing behind', async () => {
      const { files, history, close } = await start();
      const taken = await files.read(ROBOT);
      const all = [
        { path: 'Projects/New.md', name: 'New', before: '', after: 'New' },
        { path: ROBOT, name: 'Robot', before: '', after: 'Overwritten' },
      ];
      await assert.rejects(history.save(all, { kind: 'approved', title: 'x', from: 'x' }));
      assert.equal(await files.read(ROBOT), taken);
      assert.ok(!(await files.list()).includes('Projects/New.md'));
      await close?.();
    });

    test('a note without headings can be added to, and keeps its source and date', async () => {
      const { files, approve, close } = await start();
      const cases = [
        ['sources: []\nupdated:', /sources: \["Suggestion [^\n]*"\]\nupdated: 20/],
        [
          'sources: ["[[A]]"]\nupdated: 2020-01-01',
          /sources: \["\[\[A\]\]", "Suggestion [^\n]*"\]\nupdated: 20[2-9][1-9]/,
        ],
        ['sources:\n- A\nupdated:', /sources:\n- "Suggestion [^\n]*"\n- A\nupdated: 20/],
        ['sources:\nupdated:', /sources:\n  - "Suggestion [^\n]*"\nupdated: 20/],
      ] as const;
      for (const [i, [meta, expected]] of cases.entries()) {
        await files.create(`Projects/Short ${i}.md`, `---\n${meta}\n---\n\n# Short ${i}\n\nOne line.\n`);
        await approve([{ action: 'add', note: `Short ${i}`, text: 'Another.' }]);
        const text = await files.read(`Projects/Short ${i}.md`);
        assert.match(text, expected);
        assert.ok(text.endsWith('One line.\n\nAnother.\n'), text);
      }
      await close?.();
    });

    test('empty notes and unusual names can be edited, shown and undone', async () => {
      const { files, review, close } = await start();
      for (const [path, before] of [
        ['Projects/Empty.md', ''],
        ['Projects/About "X" ä.md', 'Old.\n'],
      ] as const) {
        await files.create(path, before);
        await review.edit(path, 'New.', (await review.note(path)).version);
        assert.equal(await files.read(path), 'New.\n');
        const { id, paths } = (await review.state()).history[0]!;
        assert.deepEqual(paths, [path]);
        assert.equal((await review.change(id)).notes[0]!.path, path);
        await review.undo(id);
        if (before) assert.equal(await files.read(path), before);
      }
      await close?.();
    });

    test("the user's own edit is saved only over the version it started from", async () => {
      const { files, review, close } = await start();
      const { text, version } = await review.note('Private/Health.md');
      await review.edit('Private/Health.md', `${text}\n\nMore.`, version);
      await assert.rejects(review.edit('Private/Health.md', 'Old', version), /changed somewhere else/);
      assert.match(await files.read('Private/Health.md'), /\n\nMore\.\n$/);
      const { title, from, id } = (await review.state()).history[0]!;
      assert.deepEqual([title, from], ['Your edit', '']);
      await review.undo(id);
      assert.equal((await review.note('Private/Health.md')).version, version);
      await close?.();
    });

    test('suggestions never overwrite each other, and a rejected one is gone', async () => {
      const { files, review, inbox, close } = await start();
      for (let i = 0; i < 3; i++) await inbox.add({ title: 'Same title', content: `Number ${i}` });
      const { waiting } = await review.state();
      assert.deepEqual(waiting.map((w) => w.text).sort(), ['Number 0', 'Number 1', 'Number 2']);
      await review.reject(waiting[0]!.id);
      assert.equal((await review.state()).waiting.length, 2);
      await assert.rejects(review.reject('../Private/Health.md'), /no longer in the inbox/);
      assert.ok(await files.read('Private/Health.md'));
      await close?.();
    });
  });
}

test('the database saves all notes of a change or none', async () => {
  const store = sqlStore();
  await store.create('a.md', 'a');
  await store.create('b.md', 'b');
  const file = (path: string, before: string) => ({ path, name: path, before, after: 'new' });
  await assert.rejects(
    store.save([file('a.md', 'a'), file('b.md', 'something else')], { kind: 'edited', title: '', from: '' }),
  );
  assert.deepEqual([await store.read('a.md'), await store.read('b.md'), (await store.recent()).length], ['a', 'b', 0]);
});

test('merging keeps both changes, and refuses when they touch', () => {
  const base = 'a\nb\nc\nd\ne';
  assert.equal(merge(base, 'A\nb\nc\nd\ne', 'a\nb\nc\nd\nE\nf'), 'A\nb\nc\nd\nE\nf');
  assert.equal(merge(base, 'A\nb\nc\nd\ne', 'X\nb\nc\nd\ne'), undefined);
  assert.equal(merge(base, 'A\nb\nc\nd\ne', 'a\nB\nc\nd\ne'), undefined);
  assert.equal(merge(base, 'b\nc\nd\ne', 'b\nc\nd\ne'), 'b\nc\nd\ne');
  assert.equal(merge(base, base, 'c'), 'c');
  assert.equal(merge(base, '', base), '');
});
