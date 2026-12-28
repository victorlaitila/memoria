import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { suite, test } from 'node:test';
import type { Change } from '../src/changes.ts';
import { merge } from '../src/diff.ts';
import { DiskFiles, type Files } from '../src/files.ts';
import { GitHistory, type History } from '../src/history.ts';
import { Review } from '../src/review.ts';
import { SqlStore } from '../src/sql-store.ts';
import { Inbox } from '../src/suggestions.ts';
import { Vault, WholeVault } from '../src/vault.ts';

const DEMO = join(import.meta.dirname, '../demo-vault');
const ROBOT = 'Projects/Plant Watering Robot.md';
const CAREER = 'Career/Career Overview.md';

function sqlStore() {
  const db = new DatabaseSync(':memory:');
  const sql = { exec: (query: string, ...values: (string | number | null)[]) => { const rows = db.prepare(query).all(...values); return { toArray: () => rows }; } };
  return new SqlStore(sql, (work) => {
    db.exec('BEGIN');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
}

const stores: Record<string, () => Promise<{ files: Files; history: History; close?: () => Promise<void> }>> = {
  'files and git': async () => {
    const root = await mkdtemp(join(tmpdir(), 'memoria-store-'));
    await cp(DEMO, root, { recursive: true });
    await mkdir(join(root, 'Inbox'));
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    return { files: new DiskFiles(root), history: new GitHistory(root), close: () => rm(root, { recursive: true }) };
  },
  database: async () => {
    const store = sqlStore();
    const demo = new DiskFiles(DEMO);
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
      const review = new Review(new Vault(files, ['Projects', 'Career']), new WholeVault(files, 'Inbox'), 'Inbox', history, async () => []);
      const inbox = new Inbox(files, 'Inbox', 'Test');
      const approve = async (changes: Change[], title = 'A change') => {
        await inbox.add({ title, content: 'Said so.', changes });
        const waiting = (await review.state()).waiting.at(-1)!;
        await review.approve(waiting.id, changes, waiting.preview!.version);
        return (await review.state()).history[0]!;
      };
      return { files, history, review, inbox, approve, close };
    }

    test('an approved suggestion changes the notes, is listed, and can be undone', async () => {
      const { files, review, approve, close } = await start();
      const before = await Promise.all([ROBOT, CAREER].map((path) => files.read(path)));
      const item = await approve([add('Plant Watering Robot', 'Next steps', '- Paint it.'), add('Career Overview', 'Experience', '- Built a robot.')], "Robot's paint");
      assert.deepEqual({ ...item, id: '', date: '' }, { id: '', date: '', title: "Robot's paint", from: 'Test', paths: [CAREER, ROBOT], undone: false });
      assert.match(await files.read(ROBOT), /- Paint it\./);
      const { waiting, history } = await review.state();
      assert.deepEqual([waiting.length, history.length], [0, 1]);
      const change = await review.change(item.id);
      assert.deepEqual(change.notes.map((n) => n.rows.filter((row) => row.kind === 'add' && row.text).map((row) => row.text)), [['- Built a robot.'], ['- Paint it.']]);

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

      await approve([{ action: 'replace', note: 'Plant Watering Robot', replaces: '- Second text.', text: '- Third text.' }]);
      const now = await files.read(ROBOT);
      await assert.rejects(review.undo(second.id), /changed since then/);
      assert.equal(await files.read(ROBOT), now);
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
  await assert.rejects(store.save([file('a.md', 'a'), file('b.md', 'something else')], { kind: 'edited', title: '', from: '' }));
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
