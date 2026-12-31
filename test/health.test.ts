import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findProblems } from '../src/health.ts';
import { parseNote } from '../src/vault.ts';

const META = '---\ntype: profile\nstatus: confirmed\n---\n\n';
/** What is found in notes that all link to each other, apart from what the test is about. */
const found = (contents: Record<string, string>) =>
  findProblems(Object.entries(contents).map(([path, content]) => parseNote(path, content))).map(
    ({ path, text }) => `${path}: ${text}`,
  );
const pair = (a: string, b = '') => ({ 'A/Tea.md': `${META}[[Food]]\n\n${a}`, 'A/Food.md': `${META}[[Tea]]\n\n${b}` });

test('healthy notes have no problems', () => {
  const table = '| Area | Note |\n| :-- | --: |\n| Tea | [[Food\\|food]] |';
  const code = '```\n[[Nothing]]\n| x |\n```\nWrite `[[Name]]` or `| x |`.';
  const links = '[[A/Food#Best tea, ever|x]] [[#Kinds]] [[Food#^block]] [[scan.pdf]] [[food]]';
  assert.deepEqual(found(pair(`${links}\n\n## Kinds\n\n${table}\n\n${code}`, '## Best *tea*, ever')), []);
  assert.deepEqual(found({ 'README.md': 'No details, and nothing links here.' }), []);
});

test('links that lead nowhere are found, also in the metadata', () => {
  assert.deepEqual(found(pair('[[Gone]] [[Gone]] [[Food#Old name]] [[#Missing]]')), [
    'A/Tea.md: Links to "Gone", which doesn\'t exist.',
    'A/Tea.md: Links to the heading "Old name" in "Food", which doesn\'t exist.',
    'A/Tea.md: Links to the heading "Missing" in "Tea", which doesn\'t exist.',
  ]);
  const source = META.replace('status', 'sources:\n  - "[[Old Source]]"\n  - "A chat, 2030"\nstatus');
  assert.deepEqual(found({ ...pair(''), 'A/Tea.md': `${source}[[Food]]` }), [
    'A/Tea.md: Links to "Old Source", which doesn\'t exist.',
  ]);
});

test('a table row outside its table is found', () => {
  const table = '| Area | Note |\n| --- | --- |\n| Food | Tea |';
  assert.deepEqual(found(pair(`${table}\n\nLeft out: money.\n\n| Scents | Citrus |`)), [
    'A/Tea.md: Has a table row outside a table: | Scents | Citrus |',
  ]);
});

test('notes that are alone, unreadable or have the same name are found', () => {
  assert.deepEqual(found({ ...pair(''), 'A/Alone.md': `${META}[[Alone]] [[Tea]]` }), [
    'A/Alone.md: No other note links to it.',
  ]);
  const unreadable = "A/Tea.md: The details at the top of the note are missing or can't be read.";
  assert.deepEqual(found({ ...pair(''), 'A/Tea.md': '[[Food]]' }), [unreadable]);
  assert.deepEqual(found({ ...pair(''), 'A/Tea.md': '---\ntype: "x\n---\n\n[[Food]]' }), [unreadable]);
  const same = 'Another note has the same name, so links can lead to the wrong one.';
  assert.deepEqual(found({ ...pair(''), 'B/tea.md': `${META}[[Food]]` }), [`A/Tea.md: ${same}`, `B/tea.md: ${same}`]);
});
