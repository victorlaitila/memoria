import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { answer, HEADERS, MAX_LENGTH } from './api.ts';
import { connections } from './connections.ts';
import { DiskFiles } from './files.ts';
import { GitHistory } from './history.ts';
import { Review } from './review.ts';
import { OnlineRemote, Sync } from './sync.ts';
import { Vault, WholeVault } from './vault.ts';

async function readText(request: IncomingMessage) {
  let text = '';
  request.setEncoding('utf8');
  for await (const chunk of request) if ((text += chunk).length > MAX_LENGTH) break; // the answer says it is too much
  return text;
}

try {
  const { values } = parseArgs({
    options: {
      vault: { type: 'string' },
      allow: { type: 'string', multiple: true, default: [] },
      inbox: { type: 'string' },
      sync: { type: 'string' },
      'sync-key': { type: 'string', default: join(homedir(), '.config/memoria/sync.key') },
      port: { type: 'string', default: '4747' },
    },
  });
  if (!values.vault || !values.inbox)
    throw new Error(
      'Usage: node src/dashboard.ts --vault <path> --allow <folder or note> [--allow ...] --inbox <folder> [--port 4747] [--sync <address of the online version> [--sync-key <file>]]',
    );
  const root = resolve(values.vault);
  const notes = new DiskFiles(root);
  const vault = new Vault(notes, values.allow);
  await vault.check();
  const folder = await notes.folder(values.inbox, '--inbox');
  if (vault.isAllowed(`${folder}/x`)) throw new Error('--inbox must not be a folder that is also allowed.');
  const history = new GitHistory(root);
  await history.check();
  const sync = values.sync
    ? new Sync(
        notes,
        history,
        new OnlineRemote(values.sync, (await readFile(values['sync-key'], 'utf8')).trim()),
        join(root, '.memoria/sync.json'),
      )
    : undefined;
  const review = new Review(
    vault,
    new WholeVault(notes, folder),
    folder,
    history,
    (all) => connections(root, all),
    sync,
  );
  if (sync) {
    const run = () => void sync.run((work) => review.inOrder(work));
    run();
    setInterval(run, 60_000).unref();
  }
  const pages: Record<string, [string, string]> = {
    '/': ['web/index.html', 'text/html; charset=utf-8'],
    '/style.css': ['web/style.css', 'text/css; charset=utf-8'],
    '/app.js': ['web/app.js', 'text/javascript; charset=utf-8'],
    '/markdown.js': ['web/markdown.js', 'text/javascript; charset=utf-8'],
    '/network.js': ['web/network.js', 'text/javascript; charset=utf-8'],
    '/icon.svg': ['web/icon.svg', 'image/svg+xml'],
    '/apple-touch-icon.png': ['web/apple-touch-icon.png', 'image/png'],
  };
  // Read once, so the page always fits the running program, also when the files are updated.
  const files = Object.fromEntries(
    await Promise.all(
      Object.entries(pages).map(
        async ([path, [file, type]]) =>
          [path, { type, content: await readFile(join(import.meta.dirname, file)) }] as const,
      ),
    ),
  );

  const server = createServer(async (request, response) => {
    const send = (status: number, body: unknown) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    for (const [name, value] of Object.entries(HEADERS)) response.setHeader(name, value);
    try {
      // Other websites open in the same browser must not be able to read notes or approve anything.
      const { host, origin } = request.headers;
      const { localPort } = request.socket;
      if (host !== `localhost:${localPort}` && host !== `127.0.0.1:${localPort}`)
        return send(403, { error: 'Not allowed.' });
      const path = request.url ?? '/';
      if (request.method === 'GET' && Object.hasOwn(files, path)) {
        const { type, content } = files[path]!;
        return response.writeHead(200, { 'content-type': type }).end(content);
      }
      if (!path.startsWith('/api/')) return send(404, { error: 'Not found.' });
      if (
        request.method !== 'GET' &&
        (origin !== `http://${host}` || request.headers['content-type'] !== 'application/json')
      )
        return send(403, { error: 'Not allowed.' });
      const { status, body } = await answer(
        review,
        request.method ?? '',
        path.slice('/api/'.length),
        await readText(request),
      );
      return send(status, body);
    } catch (error) {
      console.error('[memoria]', error);
      return send(500, { error: 'Something went wrong. Reload the page.' });
    }
  });
  server.on('error', (error) => {
    console.error(`[memoria] ${error.message}`);
    process.exitCode = 1;
  });
  process.on('SIGTERM', () => server.close()); // lets a change that is being saved finish
  // Only this computer can connect.
  server.listen(Number(values.port), '127.0.0.1', () =>
    console.error(`[memoria] dashboard ready at http://localhost:${(server.address() as { port: number }).port}`),
  );
} catch (error) {
  console.error(`[memoria] ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
