import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Change } from '../src/changes.ts';
import { findBroken, findLost, findMoney, findOldDates, findOpen, findSecrets, findUnlinked } from '../src/checks.ts';
import { linksIn, parseNote } from '../src/vault.ts';

const change = (before: string, after: string) => [
  {
    path: 'A/N.md',
    name: 'N',
    before: `---\nupdated: 2029-01-01\n---\n${before}`,
    after: `---\nupdated: 2030-01-01\n---\n${after}`,
  },
];
const lost = (before: string, after: string) =>
  findLost(change(before, after)).map(({ text }) => /\[\[.*?\]\]|"[^"]*"/.exec(text)![0]);

test('links and numbers that disappear are found', () => {
  assert.deepEqual(lost('- Goal: 120 g a day, from chicken.', '- Protein from tofu.'), ['"120"']);
  assert.deepEqual(lost('- Talks with Lunar. See [[Plan]].', '- Talks with Lunar.'), ['[[Plan]]']);
  assert.deepEqual(lost('- Started 2027-03 as a trainee.\n- 3 cats', '- Works there.\n- 3 cats'), ['"2027-03"']);
  assert.deepEqual(lost('- Gym 3 times.\n- 3 cats', '- Gym often.\n- 3 cats'), ['"3"']); // the same number about something else
});

test('new values, moved facts and list numbers are not lost', () => {
  assert.deepEqual(lost('*As of 2030-01-10.*', '*As of 2030-02-03.*'), []);
  assert.deepEqual(lost('- Goal: 120 g a day.', '- Goal: 140 g a day.'), []);
  assert.deepEqual(lost('- Gym 3 times. See [[Plan]].', '- Used to go to the gym 3 times. See [[plan|the plan]].'), []);
  assert.deepEqual(lost('1. Tea\n2. Milk', '- Tea\n- Milk'), []);
  assert.deepEqual(findLost([...change('- Runs 10 km.', '- Runs.'), ...change('Sport', 'Sport: runs 10 km.')]), []);
});

test('a date with a new value is not lost, but another date is', () => {
  const old = '- **Launch:** 11 March 2027, with Comet Foods as the first customer.';
  assert.deepEqual(lost(old, '- **Launch:** Week of 10 May 2027, with Comet Foods as the first customer.'), []);
  assert.deepEqual(lost(old, '- **Launch:** May 10, 2027, with Comet Foods as the first customer.'), []);
  assert.deepEqual(lost('- Met Mika on 3 March.', '- Launch on 10 May.'), ['"3"']);
  assert.deepEqual(lost('- Met Mika 11 times.', '- Met Mika on 10 May.'), ['"11"']);
});

test('an old "as of" date is found when its section gets newer news', () => {
  const old = (before: string, after: string) =>
    findOldDates(change(before, after), '2030-02-03').map(({ text }) => /as of ([\d-]+)/.exec(text)![1]);
  const jobs = '# Jobs\n\n## Now\n\n*As of 2030-01-10.*\n\n- Applied to Comet.';
  assert.deepEqual(old(jobs, `${jobs}\n- Applied to Orbit on 2030-02-02.`), ['2030-01-10']);
  assert.deepEqual(old(jobs, `${jobs.replace('01-10', '02-02')}\n- Applied to Orbit on 2030-02-02.`), []);
  assert.deepEqual(old(jobs, `${jobs}\n- Starts on 2030-05-01.`), []); // a plan
  assert.deepEqual(old(jobs, `${jobs}\n\n## Later\n\n- Sold the car on 2030-02-02.`), []); // another section
  assert.deepEqual(old('- No car (as of 2030-01-10).', '- No car (as of 2030-01-10).\n- Got a cat 2030-02-02.'), []);
});

test('two sections with the same old date get their own warnings', () => {
  const jobs = '# Jobs\n\n## Now\n\n*As of 2030-01-10.*\n\n## Later\n\n*As of 2030-01-10.*';
  const both = jobs.replace('\n\n## Later', '\n\nMoved 2030-02-02.\n\n## Later') + '\n\nMoved 2030-02-02.';
  const found = findOldDates(change(jobs, both), '2030-02-03');
  assert.equal(new Set(found.map(({ id }) => id)).size, 2);
  assert.match(found[0]!.text, / > Now says /);
  assert.match(found[1]!.text, / > Later says /);
});

test('an open remark under a changed item is found', () => {
  const open = (before: string, after: string) => findOpen(change(before, after)).length;
  const job =
    '- **Lunar: on hold**\n  - Talked to them.\n    - Asked why. No answer recorded yet.\n- Comet. No answer yet.';
  assert.equal(open(job, job.replace('on hold', 'cancelled')), 1); // not the other job
  assert.equal(open(job, `${job}\n- Orbit.`), 0);
  assert.equal(open(job, job.replace('on hold', 'cancelled').replace(' No answer recorded yet.', '')), 0);
});

test('only new links to unknown notes are broken', () => {
  assert.deepEqual(
    findBroken('[[Old gap]] [[plan#Now|x]] [[A/Plan]] [[Nowhere]]', '[[Old gap]]', ['Plan']).map(({ text }) => text),
    ['Links to "Nowhere", which doesn\'t exist yet.'],
  );
});

test('links are read in every form that Obsidian writes', () => {
  assert.deepEqual(
    linksIn('[[Plan]] [[A/Plan]] [[Plan#Now|x]] | [[Plan\\|the plan]] | [[#Here]] [[]]'),
    Array(4).fill('Plan'),
  );
});

test('a new note needs a link from another note', () => {
  const create: Change = { action: 'create', note: 'Birdhouse', text: 'About [[Birdhouse]].' };
  const add: Change = { action: 'add', note: 'Home', text: 'Built a [[birdhouse]].' };
  const notes = [parseNote('A/Birdhouse.md', 'About [[Birdhouse]].'), parseNote('A/Home.md', 'Tea.')];
  assert.equal(findUnlinked([create], notes).length, 1);
  assert.equal(findUnlinked([create, add], notes).length, 0);
  assert.equal(findUnlinked([create], [...notes, parseNote('A/Old.md', 'Wants a [[A/Birdhouse]].')]).length, 0);
});

test('private details are recognised', () => {
  for (const [text, kind] of [
    ['Visa 4111 1111 1111 1111', 'a card number'],
    ['FI21 1234 5600 0007 85', 'a bank account number'],
    ['131052-308T', 'a personal identity code'],
    ['The password is hunter22', 'a password or code'],
    ['PIN: 4821', 'a password or code'],
    ['sk-abcdefghijklmnop1234', 'a key'],
    ['Passport number: XP1234567', 'an ID, account or policy number'],
  ])
    assert.ok(findSecrets(text!).includes(kind!), text);
  for (const text of [
    'Order 4111 1111 1111 1112',
    'Lived there 2027-03 to 2030-01-15.',
    'The password is in a password manager.',
    'Pinned 2030 goals: run 1000 km.',
    'Has an insurance policy since 2028-01-01.',
    'Uses GPT-5 and an iPhone 17.',
    'https://example.com/a/123456789',
    'See https://example.com/skateboarding-in-helsinki and sk-something-much-longer.',
  ])
    assert.deepEqual(findSecrets(text), [], text);
});

test('amounts of money are recognised', () => {
  for (const text of ['5,000 €', '€5k', '3 450 euros', '$20', '100 USD'])
    assert.equal(findMoney(`Has ${text} left`).length, 1, text);
  for (const text of ['Prefers the euro.', '3 trips to Europe', 'Runs 10 km', '2030 European tour'])
    assert.deepEqual(findMoney(text), [], text);
});
