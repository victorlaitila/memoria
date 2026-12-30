import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/** Runs the real script with stand-ins for every program, and returns the commands that it started. */
async function release(failing = '', { address = 'https://memoria.example', from = 1 } = {}) {
  const folder = await mkdtemp(path.join(tmpdir(), 'memoria-release-'));
  try {
    const log = path.join(folder, 'log');
    await writeFile(log, '');
    for (const name of ['npm', 'npx', 'node', 'sleep']) {
      const file = path.join(folder, name);
      await writeFile(
        file,
        `#!/bin/sh\necho "${name} $*" >> "$LOG"\ncase "${name} $*" in "$FAILING"*) [ "$(grep -c "^$FAILING" "$LOG")" -lt "$FROM" ] || exit 1;; esac\n`,
      );
      await chmod(file, 0o755);
    }
    const { status } = spawnSync('/bin/sh', [path.join(import.meta.dirname, '../cloud/release.sh')], {
      env: {
        PATH: `${folder}:/usr/bin:/bin`,
        LOG: log,
        FAILING: failing || 'nothing',
        FROM: String(from),
        PUBLIC_URL: address,
      },
    });
    return { status, ran: await readFile(log, 'utf8') };
  } finally {
    await rm(folder, { recursive: true });
  }
}

test('a release is tested, deployed and checked', async () => {
  const { status, ran } = await release();
  assert.equal(status, 0);
  assert.match(ran, /npm test[^]*npx wrangler deploy\n(sleep 10\nnode check\.ts https:\/\/memoria\.example\n){3}$/);
});

test('nothing is deployed when a test fails or the address is missing', async () => {
  for (const { status, ran } of [
    await release('npm test'),
    await release('npm run typecheck'),
    await release('', { address: '' }),
  ]) {
    assert.notEqual(status, 0);
    assert.doesNotMatch(ran, /wrangler/);
  }
});

test('a version that is not closed to others is taken back', async () => {
  // The first answers can still come from the old version, so a later failure counts too.
  for (const from of [1, 3]) {
    const { status, ran } = await release('node check.ts', { from });
    assert.notEqual(status, 0);
    assert.equal(ran.match(/node check\.ts/g)?.length, from);
    assert.match(ran, /npx wrangler rollback --yes[^\n]*\n$/);
  }
});
