import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

// Asks each question through the real server. Passes when the expected note is among the first three
// different notes found. Tokens are estimated as characters / 4, for the search result plus the top section.
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    vault: { type: 'string', default: join(import.meta.dirname, '../test/fixtures/vault') },
    allow: { type: 'string', multiple: true, default: ['Career', 'Projects'] },
  },
});
const file = positionals[0] ?? join(import.meta.dirname, 'questions.json');
const questions: { question: string; note: string }[] = JSON.parse(await readFile(file, 'utf8'));

const client = new Client({ name: 'eval', version: '1.0.0' });
const args = [
  join(import.meta.dirname, '../src/index.ts'),
  '--vault',
  values.vault,
  ...values.allow.flatMap((a) => ['--allow', a]),
];
await client.connect(new StdioClientTransport({ command: process.execPath, args, stderr: 'inherit' }));
const call = async (name: string, input: Record<string, unknown>) =>
  ((await client.callTool({ name, arguments: input })).content as { text: string }[]).map((c) => c.text).join('\n');

let passed = 0;
let most = 0;
let total = 0;
for (const { question, note } of questions) {
  const result = await call('search', { query: question });
  const hits = [...result.matchAll(/^\[\d+\] ([^\n>]+?)(?: > ([^\n]+))?$/gm)];
  const names = [...new Set(hits.map((hit) => hit[1]!))];
  const rank = names.indexOf(note) + 1;
  const ok = rank > 0 && rank <= 3;
  const top = hits[0] ? await call('read', { note: hits[0][1]!, ...(hits[0][2] && { section: hits[0][2] }) }) : '';
  const tokens = Math.ceil((result.length + top.length) / 4);
  if (ok) passed++;
  most = Math.max(most, tokens);
  total += tokens;
  console.log(
    `${ok ? 'ok  ' : 'MISS'} rank ${rank || '-'}  ~${String(tokens).padStart(4)} tokens  ${question}${ok ? '' : `  (wanted ${note}; got ${names.slice(0, 3).join(', ') || 'nothing'})`}`,
  );
}
const overview = Math.ceil((await call('overview', {})).length / 4);
console.log(
  `\n${passed}/${questions.length} found in the first three notes. Average ~${Math.round(total / questions.length)} tokens, most ~${most}. Overview ~${overview}.`,
);
await client.close();
if (passed < questions.length) process.exitCode = 1;
