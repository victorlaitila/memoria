import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DurableObject, env } from 'cloudflare:workers';
import { AuthorizationError, CimdFetchError, OAuthProvider, type ConsentDescription, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createServer } from '../../src/server.ts';
import type { Inbox } from '../../src/suggestions.ts';
import { Vault } from '../../src/vault.ts';
import notes from './notes.json';

type Env = { OAUTH_PROVIDER: OAuthHelpers; MEMORIA: { getByName(name: string): { fetch(request: Request): Promise<Response> } } };
const { PUBLIC_URL } = env as unknown as { PUBLIC_URL: string };

const ROOT = '/tmp/vault';

/** Cloudflare gives every request its own empty /tmp, so the vault code can read files as it does on the Mac. */
function openVault() {
  for (const [path, content] of Object.entries(notes)) {
    mkdirSync(dirname(join(ROOT, path)), { recursive: true });
    writeFileSync(join(ROOT, path), content);
  }
  return new Vault(ROOT, ['Career', 'Projects', 'Filler']);
}

// The trial throws suggestions away: anyone can approve themselves, so nobody may store anything.
const inbox = { add: async ({ title }: { title: string }) => title } as unknown as Inbox;
const mcp = createMcpHandler(() => createServer(openVault(), inbox));

/** Reads and searches the notes. A Worker on the free plan gets 10 ms per request, which is too little for this. */
export class Memoria extends DurableObject {
  override fetch(request: Request) {
    return mcp.fetch(request);
  }
}

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const page = (details: ConsentDescription, handle: string) => `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Memoria trial</title>
<body style="font:17px/1.5 system-ui;max-width:26rem;margin:15vh auto;padding:0 1.5rem;background:#080b0a;color:#eef3f0">
<h1>Connect ${escape(details.clientName)}?</h1>
<p>${details.clientDomain ? `Published by <b>${escape(details.clientDomain)}</b>.` : 'This app registered itself, so its name is not verified.'}
Access goes to <b>${escape(details.redirectHost)}</b>.${details.redirectIsLoopback ? ' That is an app on your own computer.' : ''}</p>
<p>This is a trial with made-up notes only.</p>
<form method="post"><input type="hidden" name="handle" value="${escape(handle)}">
<button name="decision" value="approve">Allow</button> <button name="decision" value="deny">Deny</button></form></body></html>`;

async function authorize(request: Request, oauth: OAuthHelpers) {
  if (request.method === 'POST') {
    const form = await request.formData();
    const handle = String(form.get('handle'));
    if (form.get('decision') !== 'approve') return new Response(null, { status: 302, headers: (await oauth.denyConsent(request, handle)).headers });
    const approved = await oauth.approveConsent(request, handle);
    const { redirectTo } = await oauth.completeAuthorization({ request: approved.request, userId: 'trial', metadata: {}, scope: approved.request.scope, props: {} });
    approved.headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  }
  const asked = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(asked);
  const { handle, headers } = await oauth.beginConsent(asked);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(page(details, handle), { headers });
}

export default new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: { fetch: (request: Request, env: Env) => env.MEMORIA.getByName('main').fetch(request) },
  defaultHandler: {
    async fetch(request: Request, env: Env) {
      if (new URL(request.url).pathname !== '/authorize') return new Response('Not found', { status: 404 });
      try {
        // shortcut: a consent page without a login, because the notes are made up; needs a real login before real notes
        return await authorize(request, env.OAUTH_PROVIDER);
      } catch (error) {
        if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
        if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
          return new Response('This link has expired or the app could not be verified. Start again from the app.', { status: 400 });
        }
        throw error;
      }
    },
  },
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  clientRegistrationEndpoint: '/oauth/register',
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: ['mcp', 'offline_access'],
  requiredScopes: ['mcp'],
  resourceMetadata: { resource: `${PUBLIC_URL}/mcp`, authorization_servers: [PUBLIC_URL] },
});
