import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { DiskFiles } from './files.ts';
import { createServer } from './server.ts';
import { Inbox } from './suggestions.ts';
import { Vault } from './vault.ts';

// stdout carries MCP messages only; everything else goes to stderr.
try {
  const { values } = parseArgs({
    options: {
      vault: { type: 'string' },
      allow: { type: 'string', multiple: true, default: [] },
      suggest: { type: 'string' },
      client: { type: 'string', default: 'Unnamed AI tool' },
    },
  });
  if (!values.vault)
    throw new Error(
      'Usage: node src/index.ts --vault <path> --allow <folder or note> [--allow ...] [--client <name>] [--suggest <folder>]',
    );
  const root = resolve(values.vault);
  const files = new DiskFiles(root);
  const vault = new Vault(files, values.allow);
  const count = await vault.check();
  let inbox: Inbox | undefined;
  if (values.suggest) {
    const folder = await files.folder(values.suggest, '--suggest');
    // Otherwise unreviewed suggestions would come back in searches as if they were notes.
    if (vault.isAllowed(`${folder}/x`))
      throw new Error('--suggest must not be a folder that is also allowed for reading.');
    inbox = new Inbox(files, folder, values.client);
  }
  await createServer(vault, inbox).connect(new StdioServerTransport());
  console.error(`[memoria] ready, ${inbox ? 'can add suggestions' : 'read-only'}, ${count} notes available`);
} catch (error) {
  console.error(`[memoria] ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
