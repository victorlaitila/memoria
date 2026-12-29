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
async function suggest(ask: Ask, suggestion: object = { changes }) {
  const store = sqlStore();
  await store.create('A/Tea.md', '# Tea\n\nDrinks black tea.\n\nBuys tea with [[Secret Friend]].\n\nTea cupboard: only black tea.');
  await store.create('B/Secret Friend.md', 'Hidden.');
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  await createServer(new Vault(store, ['A']), new Inbox(store, 'Inbox', 'Test'), ask).connect(theirs);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(mine);
  const replies: string[] = [];
  const stillRight: string[] = [];
  do {
    const result = await client.callTool({ name: 'suggest', arguments: { title: 'Green tea', content: 'I drink green tea now.', stillRight, ...suggestion } });
    replies.push((result.content as { text: string }[])[0]!.text);
    stillRight.push(...[...replies.at(-1)!.matchAll(/^\[(\w+)\] |put (r\w{6}) /gm)].map((match) => match[1] ?? match[2]!));
  } while (replies.at(-1)!.startsWith('Not saved yet') && replies.length < 5);
  await client.close();
  const saved = (await store.list()).filter((path) => path.startsWith('Inbox/'));
  return { replies, saved: await Promise.all(saved.map(async (path) => parse((await store.read(path)).split('\n---\n')[0]!.slice(4)))) };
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
  assert.deepEqual(saved.map(({ review }) => review), [['"Tea cupboard: only black tea.": may be outdated. They drink green tea now.']]);
});

test('without a full answer, the suggestion is saved as not reviewed', async () => {
  const answers: Ask[] = [async () => '', async () => 'All fine!', async (_, question) => okTo(question).slice(1).join('\n'), async () => { throw new Error('no free amount left'); }];
  for (const answer of answers) {
    const { replies, saved } = await suggest(answer);
    assert.match(replies.at(-1)!, /^Saved/);
    assert.equal(saved[0].review, 'failed');
  }
});

test('the reviewer sees the change, but no names of hidden notes', async () => {
  let seen = '';
  await suggest(async (_, question) => { seen = question; return ''; });
  assert.match(seen, /- Drinks black tea\.\n1 \+ Drinks green tea\.\n2 = Buys tea with \[hidden note\]\./);
  assert.doesNotMatch(seen, /Secret/);
});

test('a suggestion without an exact change is not reviewed', async () => {
  const { saved } = await suggest(async () => assert.fail('asked'), { title: 'Piano', content: 'Plays the piano.' });
  assert.equal(saved[0].review, undefined);
});
