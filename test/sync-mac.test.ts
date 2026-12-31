import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { text } from 'node:stream/consumers';
import { hash } from '../src/hash.ts';
import { answerSync } from '../src/sync.ts';
import { sqlStore } from './sql.ts';

/** The real program, against an online version on this computer. `osascript` is replaced, so no notification is shown. */
async function start(t: { after(work: () => Promise<unknown>): void }, notes: Record<string, string>) {
  const folder = await mkdtemp(join(tmpdir(), 'memoria-sync-mac-'));
  const vault = join(folder, 'vault');
  execFileSync('git', ['init', '--quiet', vault]);
  for (const [path, content] of Object.entries(notes)) await writeFile(join(vault, path), content);
  await writeFile(join(folder, 'key'), 'made-up-key\n');
  await writeFile(join(folder, 'osascript'), '#!/bin/sh\nfor last; do :; done\necho "$last" >> "$0.log"\n');
  await chmod(join(folder, 'osascript'), 0o700);

  const online = sqlStore();
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== 'Bearer made-up-key') return response.writeHead(401).end();
    const { status, body } = await answerSync(online, request.url!.slice('/sync/'.length), await text(request));
    response.writeHead(status).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.close();
    await rm(folder, { recursive: true });
  });

  return {
    vault,
    key: join(folder, 'key'),
    notified: () => readFile(join(folder, 'osascript.log'), 'utf8').catch(() => ''),
    log: () => execFileSync('git', ['log', '--format=%s'], { cwd: vault, encoding: 'utf8' }),
    put: async (path: string, content: string | null) => {
      const now = (await online.contents([path]))[path];
      await online.apply([{ path, before: now === undefined ? null : hash(now), content }]);
    },
    online: async (path: string) => (await online.contents([path]))[path],
    mac: (path: string) => readFile(join(vault, path), 'utf8'),
    run: async (input = '', ...options: string[]) => {
      const { port } = server.address() as AddressInfo;
      const program = spawn(
        process.execPath,
        [
          join(import.meta.dirname, '../src/sync-mac.ts'),
          ...['--vault', vault, '--sync', `http://127.0.0.1:${port}`, '--sync-key', join(folder, 'key'), ...options],
        ],
        { env: { ...process.env, PATH: folder + delimiter + process.env.PATH } },
      );
      program.stdin.end(input);
      const [output, errors, code] = await Promise.all([
        text(program.stdout),
        text(program.stderr),
        new Promise((resolve) => program.on('close', resolve)),
      ]);
      return { output: output + errors, code };
    },
  };
}

test('one run syncs both ways, saves edits in the history and stops', async (t) => {
  const { run, put, online, mac, log, vault, notified } = await start(t, { 'a.md': 'a', 'b.md': 'b' });
  assert.equal((await run('', '--background')).code, 0);
  assert.equal(await online('a.md'), 'a');
  await writeFile(join(vault, 'a.md'), 'a, edited');
  assert.equal((await run('', '--background')).code, 0);
  assert.equal(log(), 'Edits made outside Memoria\nEdits made outside Memoria\n'); // also when nothing came from online
  await put('b.md', 'b, edited online');
  assert.equal((await run('', '--background')).code, 0);
  assert.deepEqual([await online('a.md'), await mac('b.md')], ['a, edited', 'b, edited online']);
  assert.equal(await notified(), '');
});

test('a conflict is notified, and the answer decides', async (t) => {
  const { run, put, online, mac, vault, notified } = await start(t, { 'CLAUDE.md': 'old', 'n.md': 'old' });
  await run();
  await put('CLAUDE.md', 'hidden\u001b[2K\u202e text');
  await put('n.md', 'online');
  await writeFile(join(vault, 'n.md'), 'mac');

  assert.equal((await run('', '--background')).code, 1);
  assert.match(await notified(), /^2 notes need your decision/);

  // No answer changes nothing, and hidden characters can be seen.
  const later = await run();
  assert.equal(later.code, 1);
  assert.match(later.output, /- hidden·\[2K· text\n\+ old/);
  assert.deepEqual([await mac('CLAUDE.md'), await mac('n.md'), await online('n.md')], ['old', 'mac', 'online']);

  assert.equal((await run('m\no\n')).code, 0);
  assert.deepEqual([await mac('CLAUDE.md'), await online('CLAUDE.md')], ['old', 'old']);
  assert.deepEqual([await mac('n.md'), await online('n.md')], ['online', 'online']);
});

test('many deletions are one question, except a note edited on the other side', async (t) => {
  const names = Array.from({ length: 7 }, (_, i) => `${i}.md`);
  const { run, put, online, mac, vault } = await start(
    t,
    Object.fromEntries(names.map((name) => [name, `Note ${name}`])),
  );
  await run();
  for (const name of names) await rm(join(vault, name));
  await put('6.md', 'edited online');
  const { output, code } = await run('o\nm\n');
  assert.equal(code, 0);
  assert.match(
    output,
    /6\.md\nDeleted on the Mac\.[^]*- edited online[^]*6 notes were deleted on the Mac:\n0\.md\n1\.md/,
  );
  assert.equal(await mac('6.md'), 'edited online');
  for (const name of names.slice(0, 6)) assert.equal(await online(name), undefined);
});

test('a problem before the sync is notified too', async (t) => {
  const { run, key, notified } = await start(t, { 'a.md': 'a' });
  await writeFile(key, 'wrong');
  const { output, code } = await run();
  assert.equal(code, 1);
  assert.match(output, /doesn't accept this Mac's sync key/);
  assert.equal(await notified(), ''); // whoever runs it by hand sees the message
  await rm(key);
  assert.equal((await run('', '--background')).code, 1);
  assert.match(await notified(), /^The sync failed: ENOENT/);
});
