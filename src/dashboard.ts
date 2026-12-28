import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import * as z from 'zod';
import { ChangeError, changesSchema } from './changes.ts';
import { connections } from './connections.ts';
import { DiskFiles } from './files.ts';
import { GitHistory } from './history.ts';
import { Review } from './review.ts';
import { Vault, WholeVault } from './vault.ts';

const id = z.string().max(300);
const actions = {
  '/api/preview': z.object({ id, changes: changesSchema }),
  '/api/approve': z.object({ id, changes: changesSchema, version: z.string() }),
  '/api/reject': z.object({ id }),
  '/api/undo': z.object({ id }),
  '/api/edit': z.object({ path: z.string().max(1000), text: z.string(), version: z.string() }),
  '/api/change': z.object({ id }),
  '/api/note': z.object({ path: z.string().max(1000) }),
  '/api/search': z.object({ query: z.string().max(300) }),
};

async function readJson(request: IncomingMessage) {
  let text = '';
  request.setEncoding('utf8');
  for await (const chunk of request) if ((text += chunk).length > 200_000) throw new ChangeError('That is too much text.');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ChangeError('The request could not be read.');
  }
}

try {
  const { values } = parseArgs({
    options: {
      vault: { type: 'string' },
      allow: { type: 'string', multiple: true, default: [] },
      inbox: { type: 'string' },
      port: { type: 'string', default: '4747' },
    },
  });
  if (!values.vault || !values.inbox) throw new Error('Usage: node src/dashboard.ts --vault <path> --allow <folder or note> [--allow ...] --inbox <folder> [--port 4747]');
  const root = resolve(values.vault);
  const notes = new DiskFiles(root);
  const vault = new Vault(notes, values.allow);
  await vault.check();
  if (vault.isAllowed(join(values.inbox, 'x'))) throw new Error('--inbox must not be a folder that is also allowed.');
  const folder = await notes.folder(values.inbox, '--inbox');
  const history = new GitHistory(root);
  await history.check();
  const review = new Review(vault, new WholeVault(notes, folder), folder, history, (all) => connections(root, all));
  const files: Record<string, [string, string]> = {
    '/': ['web/index.html', 'text/html; charset=utf-8'],
    '/style.css': ['web/style.css', 'text/css; charset=utf-8'],
    '/app.js': ['web/app.js', 'text/javascript; charset=utf-8'],
    '/markdown.js': ['web/markdown.js', 'text/javascript; charset=utf-8'],
    '/network.js': ['web/network.js', 'text/javascript; charset=utf-8'],
    '/icon.svg': ['../mac/icon.svg', 'image/svg+xml'],
  };

  const server = createServer(async (request, response) => {
    const send = (status: number, body: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    try {
      // Other websites open in the same browser must not be able to read notes or approve anything.
      const { host, origin } = request.headers;
      const { localPort } = request.socket;
      if (host !== `localhost:${localPort}` && host !== `127.0.0.1:${localPort}`) return send(403, { error: 'Not allowed.' });
      const path = request.url ?? '/';
      if (request.method === 'GET' && Object.hasOwn(files, path)) {
        const [file, type] = files[path]!;
        const content = await readFile(join(import.meta.dirname, file));
        return response.writeHead(200, { 'content-type': type }).end(content);
      }
      if (request.method === 'GET' && path === '/api/state') return send(200, await review.state());
      if (request.method !== 'POST' || !Object.hasOwn(actions, path)) return send(404, { error: 'Not found.' });
      if (origin !== `http://${host}` || request.headers['content-type'] !== 'application/json') return send(403, { error: 'Not allowed.' });

      const body = await readJson(request);
      if (path === '/api/preview') {
        const input = actions[path].parse(body);
        return send(200, await review.preview(input.id, input.changes));
      }
      if (path === '/api/change') return send(200, await review.change(actions[path].parse(body).id));
      if (path === '/api/note') return send(200, await review.note(actions[path].parse(body).path));
      if (path === '/api/search') return send(200, await review.search(actions[path].parse(body).query));
      if (path === '/api/approve') {
        const input = actions[path].parse(body);
        await review.approve(input.id, input.changes, input.version);
      } else if (path === '/api/edit') {
        const input = actions[path].parse(body);
        await review.edit(input.path, input.text, input.version);
      } else if (path === '/api/reject') await review.reject(actions[path].parse(body).id);
      else await review.undo(actions['/api/undo'].parse(body).id);
      return send(200, {});
    } catch (error) {
      if (error instanceof ChangeError) return send(409, { error: error.message });
      if (error instanceof z.ZodError) return send(400, { error: 'Choose a note and a section, and write the new text.' });
      console.error('[memoria]', error);
      return send(500, { error: 'Something went wrong, and the change may not be saved. Check the terminal where the dashboard runs.' });
    }
  });
  server.on('error', (error) => {
    console.error(`[memoria] ${error.message}`);
    process.exitCode = 1;
  });
  process.on('SIGTERM', () => server.close()); // lets a change that is being saved finish
  // Only this computer can connect.
  server.listen(Number(values.port), '127.0.0.1', () => console.error(`[memoria] dashboard ready at http://localhost:${(server.address() as { port: number }).port}`));
} catch (error) {
  console.error(`[memoria] ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
