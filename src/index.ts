import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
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
      client: { type: 'string', default: 'an AI tool' },
    },
  });
  if (!values.vault) throw new Error('Usage: node src/index.ts --vault <path> --allow <folder or note> [--allow ...] [--suggest <folder> --client <name>]');
  const root = resolve(values.vault);
  const vault = new Vault(root, values.allow);
  const count = await vault.check();
  let inbox: Inbox | undefined;
  if (values.suggest) {
    // Otherwise unreviewed suggestions would come back in searches as if they were notes.
    if (vault.isAllowed(join(values.suggest, 'x'))) throw new Error('--suggest must not be a folder that is also allowed for reading.');
    inbox = new Inbox(resolve(root, values.suggest), values.client);
    await inbox.check(root);
  }
  await createServer(vault, inbox).connect(new StdioServerTransport());
  console.error(`[memoria] ready, ${inbox ? 'can add suggestions' : 'read-only'}, ${count} notes available`);
} catch (error) {
  console.error(`[memoria] ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
