import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { parse } from 'yaml';
import type { Ask } from '../src/reviewer.ts';
import { createServer } from '../src/server.ts';
import { Inbox } from '../src/suggestions.ts';
import { Vault } from '../src/vault.ts';
import { sqlStore } from './sql.ts';

const changes = [{ action: 'replace', note: 'Tea', replaces: 'Drinks black tea.', text: 'Drinks green tea.' }];
const okTo = (question: string) => [...question.matchAll(/^(\d+) [=+] /gm)].map(([, n]) => `${n} OK`);

/** Sends a suggestion, answers every request for codes, and returns the replies and what was saved. */
async function suggest(ask: Ask, suggestion: object = { changes }, notes: Record<string, string> = {}) {
  const store = sqlStore();
  await store.create(
    'A/Tea.md',
    '# Tea\n\nDrinks black tea.\n\nBuys 3 teas with [[Secret Friend]].\n\nTea cupboard: only black tea.',
  );
  await store.create('B/Secret Friend.md', 'Hidden.');
  for (const [path, text] of Object.entries(notes)) await store.create(path, text);
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  await createServer(new Vault(store, ['A']), new Inbox(store, 'Inbox', 'Test'), ask).connect(theirs);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(mine);
  const replies: string[] = [];
  const stillRight: string[] = [];
  do {
    const result = await client.callTool({
      name: 'suggest',
      arguments: { title: 'Green tea', content: 'I drink green tea now.', stillRight, ...suggestion },
    });
    replies.push((result.content as { text: string }[])[0]!.text);
    stillRight.push(
      ...[...replies.at(-1)!.matchAll(/^\[(\w+)\] |put (r\w{6}) /gm)].map((match) => match[1] ?? match[2]!),
    );
  } while (replies.at(-1)!.startsWith('Not saved yet') && replies.length < 5);
  await client.close();
  const saved = (await store.list()).filter((path) => path.startsWith('Inbox/'));
  return {
    replies,
    saved: await Promise.all(saved.map(async (path) => parse((await store.read(path)).split('\n---\n')[0]!.slice(4)))),
  };
}

test('a suggestion without problems is saved at once', async () => {
  const { replies, saved } = await suggest(async (_, question) => okTo(question).join('\n'));
  assert.equal(replies.filter((text) => text.includes('second AI')).length, 0);
  assert.deepEqual(saved[0].review, []);
});

test('the tool gets one chance to fix a problem, and what remains is saved for the user', async () => {
  const { replies, saved } = await suggest(async (_, question) => {
    const rows = okTo(question);
    const cupboard = rows.length; // the last line of the note
    rows[cupboard - 1] = `${cupboard}. **OUTDATED** - They drink green tea now.`;
    return `Here you go:\n${rows.join('\n')}`;
  });
  assert.equal(replies.filter((text) => text.includes('A second AI')).length, 1);
  assert.match(replies.at(-1)!, /^Saved/);
  assert.deepEqual(
    saved.map(({ review }) => review),
    [['"Tea cupboard: only black tea.": may be outdated. They drink green tea now.']],
  );
});

test('without a full answer, the suggestion is saved as not reviewed', async () => {
  const answers: Ask[] = [
    async () => '',
    async () => 'All fine!',
    async (_, question) => okTo(question).slice(1).join('\n'),
    async () => {
      throw new Error('no free amount left');
    },
  ];
  for (const answer of answers) {
    const { replies, saved } = await suggest(answer);
    assert.match(replies.at(-1)!, /^Saved/);
    assert.equal(saved[0].review, 'failed');
  }
});

test('a long suggestion is checked in parts, and a problem in one is not lost', async () => {
  const text = Array.from({ length: 14 }, (_, i) => `Tea number${i} is green.`).join('\n');
  const long = { changes: [{ ...changes[0], text }] };
  const isFirst = (question: string) => / from 1 to /.test(question);
  let asked = 0;
  const { saved } = await suggest(async (_, question) => {
    asked++;
    const rows = okTo(question); // also about the lines of the other part
    if (isFirst(question)) rows[0] = '1 + tea: said; green: nowhere. INVENTED They said black. The rest is OK. OK';
    return rows.join('\n');
  }, long);
  assert.equal(asked, 4); // two parts, before and after the chance to fix
  assert.equal(saved[0].review.length, 1);
  assert.match(saved[0].review[0], /may say more than you did\. They said black/);

  const half = await suggest(async (_, question) => (isFirst(question) ? okTo(question).join('\n') : ''), long);
  assert.equal(half.saved[0].review, 'failed');
});

test('a huge suggestion is saved without asking the second AI', async () => {
  const text = Array.from({ length: 100 }, (_, i) => `Tea number${i} is green.`).join('\n');
  let asked = 0;
  const { saved } = await suggest(async () => (asked++, ''), { changes: [{ ...changes[0], text }] });
  assert.equal(asked, 0);
  assert.equal(saved[0].review, 'failed');
});

test('a strange answer does not keep the search busy', async () => {
  const started = performance.now();
  for (const strange of [`1 ${'.'.repeat(20_000)}`, '1 + a; '.repeat(5000), '1\n'.repeat(20_000)]) {
    const { saved } = await suggest(async () => strange);
    assert.equal(saved[0].review, 'failed');
  }
  assert.ok(performance.now() - started < 5000);
});

test('a skipped line is asked about once more', async () => {
  const questions: string[] = [];
  const { saved } = await suggest(async (_, question) => {
    questions.push(question);
    return question.includes('only these numbers: 2,')
      ? '2 = OUTDATED Not any more.'
      : okTo(question).toSpliced(1, 1).join('\n');
  });
  assert.equal(questions.length, 4); // twice, before and after the chance to fix
  assert.match(saved[0].review[0], /Not any more/);
});

test('related lines are asked about once, and new ones are left for the user', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const plans = `# Plans\n\n## Now\n\n- Comet job: open.\n- Asked Comet about it.\n\n## Later\n\n- Comet job or a trip.\n- Trip to Rome.\n- Save up first.`;
  const now = { action: 'replace', note: 'Plans', replaces: '- Comet job: open.', text: '- Comet job: on hold.' };
  const later = { action: 'replace', note: 'Plans', replaces: '- Comet job or a trip.', text: '- A trip.' };
  let round = 0;
  const changes = () => (round++ ? [now, later] : [now]);
  const { replies, saved } = await suggest(
    async (_, question) => okTo(question).join('\n'),
    Object.defineProperty({ content: 'The Comet job is on hold.' }, 'changes', { get: changes, enumerable: true }),
    { 'A/Plans.md': plans },
  );
  assert.equal(replies.length, 2, replies.join('\n---\n'));
  assert.match(replies[1]!, /^Saved/);
  const lines = (items: { line: string }[]) => items.map(({ line }) => line);
  assert.ok(lines(saved[0].checked).includes('- Asked Comet about it.'));
  assert.ok(lines(saved[0].unchecked).includes('- Save up first.'));
  const log = logged.mock.calls.map(({ arguments: parts }) => parts.join(' '));
  assert.match(log[0]!, /sent back, 0 points and \d+ related lines$/);
  assert.match(log[1]!, /saved, second AI answered$/);
});

test('the log has the reason for a refusal, but nothing from the notes', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const refused = async (change: object) =>
    suggest(
      async () => '',
      { changes: [{ action: 'add', note: 'Tea', text: '- Oolong.', ...change }] },
      {
        'A/Tea times.md': '# Tea times\n\n## Morning: early\n\n- Tea.',
      },
    );
  await refused({ note: 'Secret Friend' });
  await refused({ note: 'Tea times', section: 'Evening' });
  await refused({ note: 'Tea times' });
  await refused({ action: 'create', note: 'Oolong' });
  await refused({ note: 'Oolong "Best" Tea' });
  await refused({ text: 'My pin is 1234.' });
  const log = logged.mock.calls.map(({ arguments: parts }) => parts.join(' ')).join('\n');
  assert.equal(log.split('\n').length, 6, log);
  assert.doesNotMatch(log, /Secret|Tea|Oolong|Best|Evening|Morning|1234/);
  assert.match(log, /No note called "…" is available/);
});

test('the reviewer sees the change, but no names of hidden notes', async () => {
  let seen = '';
  await suggest(async (_, question) => {
    seen = question;
    return '';
  });
  assert.match(seen, /- Drinks black tea\.\n1 \+ Drinks green tea\.\n2 = Buys 3 teas with \[hidden note\]\./);
  assert.doesNotMatch(seen, /Secret/);
});

test('a suggestion without an exact change is not reviewed', async () => {
  const { saved } = await suggest(async () => assert.fail('asked'), { title: 'Piano', content: 'Plays the piano.' });
  assert.equal(saved[0].review, undefined);
});

test('private details are refused before anything is saved or sent to the second AI', async () => {
  const { replies, saved } = await suggest(async () => assert.fail('asked'), { content: 'My password is hunter22.' });
  assert.match(replies[0]!, /^Nothing was saved\. .*password/);
  assert.doesNotMatch(replies[0]!, /hunter22/);
  assert.deepEqual(saved, []);
});

test('private details are also found at the start of a line', async () => {
  const text = 'My account:\nFI21 1234 5600 0007 85';
  for (const suggestion of [{ content: text }, { changes: [{ ...changes[0], text }] }]) {
    const { replies, saved } = await suggest(async () => assert.fail('asked'), suggestion);
    assert.match(replies[0]!, /^Nothing was saved\. .*bank account/);
    assert.deepEqual(saved, []);
  }
});

test('in a long note, the reviewer also gets related lines that are far from the change', async () => {
  let seen = '';
  const filler = Array.from({ length: 400 }, (_, i) => `- Ordinary line about topic${i}.`).join('\n');
  await suggest(
    async (_, question) => ((seen = question), ''),
    {
      title: 'Sauna',
      content: 'The sauna is gone.',
      changes: [{ ...changes[0], note: 'Home', replaces: 'Has a sauna.', text: 'Has no sauna.' }],
    },
    { 'A/Home.md': `# Home\n\nHas a sauna.\n\n${filler}\n\nWarms the sauna on Fridays.` },
  );
  assert.match(seen, /= \(Home\) Warms the sauna on Fridays\./);
  assert.equal(seen.match(/Warms the sauna/g)!.length, 1);
});

test('a change that loses very many numbers can still be saved', async () => {
  const rows = Array.from(
    { length: 80 },
    (_, i) => `- Item ${i + 100} of kind${String.fromCharCode(97 + (i % 26))}${i}`,
  ).join('\n');
  const { replies } = await suggest(
    async () => '',
    {
      title: 'List',
      content: 'The list is gone.',
      changes: [{ ...changes[0], note: 'List', replaces: rows, text: 'Nothing.' }],
    },
    { 'A/List.md': `# List\n\n${rows}` },
  );
  assert.match(replies.at(-1)!, /^Saved/);
});

test('whether a hidden note has the name of a new one does not show', async () => {
  const answer = async (name: string) => {
    const create = { action: 'create', note: name, folder: 'A', text: 'New.' };
    const link = {
      action: 'replace',
      note: 'Tea',
      replaces: 'Drinks black tea.',
      text: `Drinks tea with [[${name}]].`,
    };
    const flagAll: Ask = async (_, question) => okTo(question).join('\n').replaceAll('OK', 'OUTDATED');
    const { replies } = await suggest(flagAll, { changes: [create, link] });
    assert.ok(replies.some((text) => text.includes('A second AI')));
    return replies
      .join('\n')
      .replaceAll(name, 'X')
      .replace(/\[\w{6}\]/g, '');
  };
  assert.equal(await answer('Secret Friend'), await answer('Nobody'));
});

test('a new section does not tell whether a guessed name of a hidden note is right', async () => {
  const answer = async (guess: string) => {
    const { replies } = await suggest(
      async (_, question) => okTo(question).join('\n'),
      { changes: [{ action: 'add', note: 'Plans', text: `## Lunch with [[${guess}]]\n\n- Soup.` }] },
      { 'A/Plans.md': '# Plans\n\n## Lunch with [[Secret Friend]]\n\n- Salad.' },
    );
    return replies.map((text) => text.replaceAll(guess, '…').replace(/^\[\w+\]/gm, '[…]'));
  };
  assert.deepEqual(await answer('Secret Friend'), await answer('Someone Else'));
});

test('a link to a hidden note gets the same answer as one to a note that does not exist', async () => {
  const answer = async (name: string) =>
    (await suggest(async () => '', { changes: [{ ...changes[0], text: `Drinks green tea with [[${name}]].` }] }))
      .replies[0]!;
  assert.match(await answer('Nobody'), /Links to "Nobody", which doesn't exist yet/);
  assert.match(await answer('Secret Friend'), /Links to "Secret Friend", which doesn't exist yet/);
});

test('a lost number is shown without the names of hidden notes', async () => {
  const { replies } = await suggest(async () => '', {
    changes: [{ action: 'replace', note: 'Tea', replaces: 'Buys 3 teas', text: 'Buys teas' }],
  });
  assert.match(replies[0]!, /"3" is no longer in the notes that change\. It was in: Buys 3 teas with \[hidden note\]/);
  assert.doesNotMatch(replies.join(), /Secret/);
});
