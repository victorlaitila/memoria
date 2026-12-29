import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyChanges, type Change } from '../src/changes.ts';
import { findRelated } from '../src/related.ts';
import { Vault } from '../src/vault.ts';
import { sqlStore } from './sql.ts';

const filler = Array.from({ length: 40 }, (_, i) => `- Ordinary line about topic${i} and matter${i}.`).join('\n');
async function related(
  notes: Record<string, string>,
  suggestion: { title: string; content: string; changes?: Change[] },
) {
  const store = sqlStore();
  for (const [path, text] of Object.entries({ 'A/Filler.md': filler, ...notes })) await store.create(path, text);
  const vault = new Vault(store, ['A']);
  const files = await applyChanges(vault, suggestion.changes ?? [], { source: 's', date: '2030-01-01' });
  return (await findRelated(vault, suggestion, files)).map(({ place, line }) => `${place}: ${line}`);
}
const replace = (note: string, replaces: string, text: string): Change => ({ action: 'replace', note, replaces, text });

const jobs = {
  'A/Jobs.md':
    '# Jobs\n\n## Now\n\n*As of January.*\n\n- Interviewing at Lunar Cargo.\n  - Waiting to hear about the final round.\n\n## Other\n\nLikes tea.',
  'A/Preparation.md': '# Preparation\n\nFor the Lunar Cargo interview.',
  'A/Old interview.md': '---\ntype: source\n---\nLunar Cargo interview, as told.',
  'B/Secret.md': '# Secret\n\nLunar Cargo interview secret.',
};
const news = { title: 'Lunar Cargo on hold', content: 'Lunar Cargo put the interview process on hold.' };

test('lines that mention the same things or are next to a replaced line come up', async () => {
  const found = await related(jobs, {
    ...news,
    changes: [replace('Jobs', 'Interviewing at Lunar Cargo.', 'Lunar Cargo: on hold.')],
  });
  assert.deepEqual(found, [
    'Jobs > Now: *As of January.*',
    'Jobs > Now: - Waiting to hear about the final round.',
    'Preparation: For the Lunar Cargo interview.',
  ]);
});

test('lines that the suggestion already corrects do not come up', async () => {
  const changes = [
    replace(
      'Jobs',
      '*As of January.*\n\n- Interviewing at Lunar Cargo.\n  - Waiting to hear about the final round.',
      '*As of March.*\n\n- Lunar Cargo: on hold.',
    ),
    replace('Preparation', 'For the Lunar Cargo interview.', 'For the Lunar Cargo interview, which is on hold.'),
  ];
  assert.deepEqual(await related(jobs, { ...news, changes }), []);
});

test('plain text finds the notes it belongs to, and new topics find nothing', async () => {
  assert.deepEqual(await related(jobs, news), [
    'Jobs > Now: - Interviewing at Lunar Cargo.',
    'Preparation: For the Lunar Cargo interview.',
  ]);
  assert.deepEqual(await related(jobs, { title: 'Reading', content: 'A book about the moon and cargo.' }), []); // one shared word
  assert.deepEqual(await related(jobs, { title: 'New car', content: 'Bought a red bicycle.' }), []);
});

test('in a note that changes, one unusual word is enough', async () => {
  const notes = {
    'A/Food.md':
      '# Food\n\n## Habits\n\n- Supplements: creatine.\n\n## Open questions\n\n- Any other supplements?\n- Height?',
    'A/Shop.md': 'Sells supplements.',
  };
  const changes = [replace('Food', '- Supplements: creatine.', '- Supplements: creatine and zinc.')];
  assert.deepEqual(await related(notes, { title: 'Zinc', content: 'I also take zinc.', changes }), [
    'Food > Open questions: - Any other supplements?',
  ]);
});

test('a linked note is also compared with the lines around the change', async () => {
  const notes = {
    'A/Jobs.md': '# Jobs\n\n- Interviewing at Lunar. See [[Plan]].\n- Next: the panel.',
    'A/Plan.md': 'Present the robot at the panel.',
    'A/Other.md': 'A wooden panel.',
  };
  const changes = [replace('Jobs', '- Interviewing at Lunar. See [[Plan]].', '- Lunar: on hold. See [[Plan]].')];
  assert.deepEqual(await related(notes, { title: 'Hold', content: 'On hold.', changes }), [
    'Jobs: - Next: the panel.',
    'Plan: Present the robot at the panel.',
  ]);
});

test('a line that already links to the name of a new note comes up', async () => {
  const notes = { 'A/Plans.md': '# Plans\n\n- Planning a camera, see [[Birdhouse Camera]].\n- Plays chess.' };
  const changes: Change[] = [{ action: 'create', note: 'Birdhouse Camera', folder: 'A', text: 'It films birds.' }];
  assert.deepEqual(await related(notes, { title: 'Birdhouse camera', content: 'I started it.', changes }), [
    'Plans: - Planning a camera, see [[Birdhouse Camera]].',
  ]);
});

test('names of hidden notes do not come up', async () => {
  const found = await related({ ...jobs, 'A/Links.md': 'Lunar Cargo interview: see [[Secret]].' }, news);
  assert.ok(found.includes('Links: Lunar Cargo interview: see [hidden note].'));
  assert.doesNotMatch(found.join(), /Secret|secret/);
});
