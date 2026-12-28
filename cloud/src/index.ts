import { DurableObject, env } from 'cloudflare:workers';
import { AuthorizationError, CimdFetchError, OAuthProvider, type ConsentDescription, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { answer, HEADERS } from '../../src/api.ts';
import { Review } from '../../src/review.ts';
import { createServer, toolNames } from '../../src/server.ts';
import { SqlStore, type Sql } from '../../src/sql-store.ts';
import { Inbox } from '../../src/suggestions.ts';
import { Vault, WholeVault } from '../../src/vault.ts';
import notes from './notes.json';

type Storage = { sql: Sql; kv: { get<T>(key: string): T | undefined; put(key: string, value: unknown): void }; transactionSync<T>(work: () => T): T };
type DurableObjectState = { storage: Storage; blockConcurrencyWhile<T>(work: () => Promise<T>): Promise<T> };
type Env = { OAUTH_PROVIDER: OAuthHelpers; MEMORIA: { getByName(name: string): Pick<Memoria, 'fetch' | 'dashboard'> }; ASSETS: { fetch(url: string): Promise<Response> } };
const { PUBLIC_URL, TEAM_DOMAIN, POLICY_AUD, OWNER_EMAIL } = env as unknown as Record<'PUBLIC_URL' | 'TEAM_DOMAIN' | 'POLICY_AUD' | 'OWNER_EMAIL', string>;
for (const [name, value] of Object.entries({ PUBLIC_URL, TEAM_DOMAIN, POLICY_AUD, OWNER_EMAIL })) {
  if (!value) throw new Error(`The setting ${name} is missing.`); // without it, a check below could pass for anyone
}

/** What ChatGPT can read. The dashboard shows the user everything. */
const SCOPE = ['Career', 'Projects', 'Filler'];
const INBOX = 'Inbox';

/** Keeps the notes and works with them. A Worker on the free plan gets 10 ms per request, which is too little for this. */
export class Memoria extends DurableObject {
  private readonly mcp: ReturnType<typeof createMcpHandler>;
  private readonly review: Review;
  private readonly storage: Storage;

  constructor(state: DurableObjectState, bindings: Env) {
    super(state, bindings);
    this.storage = state.storage;
    const store = new SqlStore(state.storage.sql, (work) => state.storage.transactionSync(work));
    // shortcut: starts with made-up notes; the sync with the Mac replaces this
    state.blockConcurrencyWhile(async () => {
      if (!(await store.list()).length) for (const [path, content] of Object.entries(notes)) await store.create(path, content);
    });
    const vault = new Vault(store, SCOPE);
    const inbox = new Inbox(store, INBOX, 'ChatGPT');
    this.review = new Review(vault, new WholeVault(store, INBOX), INBOX, store, async (all) => {
      const seen = this.storage.kv.get<{ started: string; used?: string }>('ChatGPT');
      return seen ? [{ client: 'ChatGPT', tools: toolNames(true), ...seen, sees: all.filter((note) => vault.isAllowed(note.path)).map((note) => note.path) }] : [];
    });
    this.mcp = createMcpHandler(() => createServer(vault, inbox));
  }

  /** Requests from ChatGPT, which can only read and suggest. */
  override async fetch(request: Request) {
    const text = await request.text();
    const now = new Date().toISOString();
    const seen = this.storage.kv.get<object>('ChatGPT') ?? { started: now };
    this.storage.kv.put('ChatGPT', { ...seen, ...(text.includes('"tools/call"') && { used: now }) });
    return this.mcp.fetch(new Request(request, { body: text || null }));
  }

  /** Requests from the user's dashboard, which can also change notes. Only for a checked login. */
  dashboard(method: string, action: string, text: string) {
    return answer(this.review, method, action, text);
  }
}

const keys = createRemoteJWKSet(new URL(`${TEAM_DOMAIN}/cdn-cgi/access/certs`));

/**
 * Cloudflare Access asks for the login before a request gets here. This checks its signed proof again, and
 * that it is the owner, so a mistake in the Access settings doesn't let anyone in.
 */
async function isOwner(request: Request) {
  const proof = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!proof) return false;
  try {
    const { payload } = await jwtVerify(proof, keys, { issuer: TEAM_DOMAIN, audience: POLICY_AUD, algorithms: ['RS256'], requiredClaims: ['exp'] });
    return typeof payload.email === 'string' && payload.email.toLowerCase() === OWNER_EMAIL.toLowerCase();
  } catch (error) {
    console.warn('login refused:', error instanceof Error ? error.message : error);
    return false;
  }
}

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const page = (details: ConsentDescription, handle: string) => `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Memoria</title>
<body style="font:17px/1.5 system-ui;max-width:26rem;margin:15vh auto;padding:0 1.5rem;background:#080b0a;color:#eef3f0">
<h1>Connect ${escape(details.clientName)}?</h1>
<p>${details.clientDomain ? `Published by <b>${escape(details.clientDomain)}</b>.` : 'This app registered itself, so its name is not verified.'}
Access goes to <b>${escape(details.redirectHost)}</b>.${details.redirectIsLoopback ? ' That is an app on your own computer.' : ''}</p>
<p>It can read your notes and suggest changes, but not edit them.</p>
<form method="post"><input type="hidden" name="handle" value="${escape(handle)}">
<button name="decision" value="approve">Allow</button> <button name="decision" value="deny">Deny</button></form></body></html>`;

const FILES = ['app.js', 'icon.svg', 'markdown.js', 'network.js', 'style.css'];

async function dashboard(request: Request, env: Env, path: string) {
  const send = (status: number, body: unknown) => Response.json(body, { status, headers: HEADERS });
  if (request.method === 'GET' && (path === '' || FILES.includes(path))) {
    const file = await env.ASSETS.fetch(`${PUBLIC_URL}/${path || 'index.html'}`);
    return new Response(file.body, { status: file.status, headers: { ...HEADERS, 'content-type': file.headers.get('content-type') ?? 'text/plain' } });
  }
  if (!path.startsWith('api/')) return send(404, { error: 'Not found.' });
  // Other websites open in the same browser must not be able to change anything.
  if (request.method !== 'GET' && (request.headers.get('origin') !== PUBLIC_URL || request.headers.get('content-type') !== 'application/json')) return send(403, { error: 'Not allowed.' });
  const { status, body } = await env.MEMORIA.getByName('main').dashboard(request.method, path.slice('api/'.length), await request.text());
  return send(status, body);
}

async function authorize(request: Request, oauth: OAuthHelpers) {
  if (request.method === 'POST') {
    const form = await request.formData();
    const handle = String(form.get('handle'));
    if (form.get('decision') !== 'approve') return new Response(null, { status: 302, headers: (await oauth.denyConsent(request, handle)).headers });
    const approved = await oauth.approveConsent(request, handle);
    const { redirectTo } = await oauth.completeAuthorization({ request: approved.request, userId: 'owner', metadata: {}, scope: approved.request.scope, props: {} });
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
      const { pathname } = new URL(request.url);
      if (pathname === '/' || pathname === '/app') return Response.redirect(`${PUBLIC_URL}/app/`, 302);
      if (pathname !== '/authorize' && !pathname.startsWith('/app/')) return new Response('Not found', { status: 404 });
      if (!(await isOwner(request))) return new Response('Only the owner can open this page.', { status: 403 });
      if (pathname !== '/authorize') return dashboard(request, env, pathname.slice('/app/'.length));
      try {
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
