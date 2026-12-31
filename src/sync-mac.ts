import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { compare } from './diff.ts';
import { DiskFiles } from './files.ts';
import { GitHistory } from './history.ts';
import { OnlineRemote, Sync, type Clash, type Keep } from './sync.ts';

/** More deleted notes than this are shown as one list with one question. */
const MAX_SHOWN = 5;
const TRIES = 5;

/** Hidden characters could make the Terminal show something else than what is in the note. */
const visible = (text: string) => text.replace(/(?!\t)[\p{Cc}\p{Cf}]/gu, '·');

const notify = (text: string) =>
  promisify(execFile)('osascript', [
    '-e',
    'on run argv',
    '-e',
    'display notification (item 1 of argv) with title "Memoria"',
    '-e',
    'end run',
    text,
  ]).catch((error: unknown) => console.error('[memoria] no notification:', error));

function describe({ path, mac, online }: Clash) {
  const title = `\n${visible(path)}`;
  const deleted = mac === undefined ? '\nDeleted on the Mac.' : online === undefined ? '\nDeleted online.' : '';
  const signs = { same: '  ', add: '+ ', remove: '- ', gap: '  ...' };
  const rows = compare(online ?? '', mac ?? '').map(({ kind, text }) => signs[kind] + visible(text));
  return `${title}${deleted}\n- is online, + is on the Mac\n\n${rows.join('\n')}`;
}

/** Asks about each note. A large deletion is one question, without the notes that were edited on the other side. */
async function decide(sync: Sync) {
  const { clashes } = sync.status();
  const groups = clashes.filter((clash) => !clash.held).map((clash) => [clash]);
  for (const side of ['mac', 'online'] as const) {
    const deleted = clashes.filter((clash) => clash.held && clash[side] === undefined);
    groups.push(...(deleted.length > MAX_SHOWN ? [deleted] : deleted.map((clash) => [clash])));
  }

  const terminal = createInterface({ input: process.stdin });
  const answers = terminal[Symbol.asyncIterator]();
  try {
    for (const group of groups) {
      console.log(
        group.length === 1
          ? describe(group[0]!)
          : `\n${group.length} notes were deleted ${group[0]!.mac === undefined ? 'on the Mac' : 'online'}:\n${group.map(({ path }) => visible(path)).join('\n')}`,
      );
      process.stdout.write('\nKeep the Mac (m), online (o), or decide later (Enter)? ');
      const answer = String((await answers.next()).value ?? '').trim(); // nobody there to answer means later
      const keep = ({ m: 'mac', o: 'online' } as Record<string, Keep>)[answer.toLowerCase()];
      if (keep) await sync.resolve(group, keep);
    }
  } finally {
    terminal.close();
  }
}

const { values } = parseArgs({
  options: {
    vault: { type: 'string' },
    sync: { type: 'string' },
    'sync-key': { type: 'string', default: join(homedir(), '.config/memoria/sync.key') },
    background: { type: 'boolean', default: false },
  },
});

/** Syncs once, and returns what the user has to know. */
async function main() {
  if (!values.vault || !values.sync)
    throw new Error(
      'Usage: node src/sync-mac.ts --vault <path> --sync <address of the online version> [--sync-key <file>] [--background]',
    );
  const root = resolve(values.vault);
  const history = new GitHistory(root);
  await history.check();
  const key = (await readFile(values['sync-key'], 'utf8')).trim();
  const sync = new Sync(
    new DiskFiles(root),
    history,
    new OnlineRemote(values.sync, key),
    join(root, '.memoria/sync.json'),
  );
  // shortcut: nothing stops two syncs at the same time. Both check a note right before writing it, so one of them only has to run again.
  const run = () => sync.run((work) => work());

  await history.saveOtherEdits();
  await run();
  // After the Mac wakes up, the network can take a moment.
  for (let i = 1; values.background && sync.status().problem && i < TRIES; i++) {
    await wait(60_000);
    await run();
  }
  if (sync.status().clashes.length && !values.background) {
    await decide(sync);
    await run();
  }
  const { problem, clashes } = sync.status();
  if (problem) return problem;
  if (clashes.length)
    return `${clashes.length === 1 ? 'One note needs' : `${clashes.length} notes need`} your decision. Run ~/.config/memoria/sync in the Terminal.`;
}

const problem = await main().catch((error: unknown) => {
  console.error('[memoria]', error);
  return `The sync failed: ${error instanceof Error ? error.message : error}`;
});
console.log(new Date().toISOString(), problem ?? 'Synced.');
if (problem) {
  process.exitCode = 1;
  if (values.background) await notify(problem);
}
