import { timingSafeEqual } from 'node:crypto';
import { DurableObject, env } from 'cloudflare:workers';
import {
  AuthorizationError,
  CimdFetchError,
  OAuthProvider,
  type ConsentDescription,
  type OAuthHelpers,
} from '@cloudflare/workers-oauth-provider';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { answer, HEADERS } from '../../src/api.ts';
import { hash } from '../../src/hash.ts';
import { Review } from '../../src/review.ts';
import { createServer, toolNames } from '../../src/server.ts';
import { SqlStore, type Sql } from '../../src/sql-store.ts';
import { Inbox } from '../../src/suggestions.ts';
import { answerSync } from '../../src/sync.ts';
import { Vault, WholeVault } from '../../src/vault.ts';
import { answerOf, type Ai } from './ai.ts';
import { GOOGLE, isGemini, isGeminiId } from './gemini.ts';
import notes from './notes.json' with { type: 'json' };

type Storage = {
  sql: Sql;
  kv: { get<T>(key: string): T | undefined; put(key: string, value: unknown): void };
  transactionSync<T>(work: () => T): T;
};
type DurableObjectState = { storage: Storage; blockConcurrencyWhile<T>(work: () => Promise<T>): Promise<T> };
type Env = {
  AI: Ai;
  OAUTH_PROVIDER: OAuthHelpers;
  MEMORIA: { getByName(name: string): Pick<Memoria, 'fetch' | 'dashboard' | 'sync'> };
  ASSETS: { fetch(url: string): Promise<Response> };
};
const { PUBLIC_URL, TEAM_DOMAIN, POLICY_AUD, OWNER_EMAIL } = env as unknown as Record<
  'PUBLIC_URL' | 'TEAM_DOMAIN' | 'POLICY_AUD' | 'OWNER_EMAIL',
  string
>;
const isLocal = PUBLIC_URL.startsWith('http://localhost:');

/**
 * SCOPE is what the AI tools can read, separated by commas. The dashboard shows the user everything.
 * SCOPE_GEMINI is the part of it that Gemini can read. Without it, Gemini can't connect.
 * VAULT is the name of the real notes, which come from the Mac. Without it, there are only made-up notes.
 */
const {
  VAULT,
  INBOX = 'Inbox',
  SCOPE = 'Career,Projects,Filler',
  SCOPE_GEMINI,
} = env as unknown as { VAULT?: string; INBOX?: string; SCOPE?: string; SCOPE_GEMINI?: string };

/** The AI tools that can connect, by the website that receives the access. Nobody else gets as far as the question to the owner. */
const CLIENTS: Record<string, string> = {
  'chatgpt.com': 'ChatGPT',
  'claude.ai': 'Claude',
  ...(SCOPE_GEMINI && { [GOOGLE]: 'Gemini' }),
  ...(isLocal && { 'example.com': 'Check' }),
};
/** Tells the storage which AI tool is asking. Always set here, so a tool can't choose it. */
const CLIENT_HEADER = 'x-memoria-client';
/** The hash of the key that the Mac syncs with. Without it, there is no sync. */
const { SYNC_KEY_HASH } = env as unknown as { SYNC_KEY_HASH?: string };
for (const [name, value] of Object.entries({ PUBLIC_URL, TEAM_DOMAIN, POLICY_AUD, OWNER_EMAIL })) {
  if (!value) throw new Error(`The setting ${name} is missing.`); // without it, a check below could pass for anyone
}

/** Checks suggestions. The best of four in eval-review.ts. */
const REVIEWER = '@cf/qwen/qwen3.8-27b';

/** Keeps the notes and works with them. A Worker on the free plan gets 10 ms per request, which is too little for this. */
export class Memoria extends DurableObject {
  private readonly mcp: Record<string, ReturnType<typeof createMcpHandler>>;
  private readonly review: Review;
  private readonly store: SqlStore;
  private readonly storage: Storage;

  constructor(state: DurableObjectState, bindings: Env) {
    super(state, bindings);
    this.storage = state.storage;
    const store = new SqlStore(state.storage.sql, (work) => state.storage.transactionSync(work));
    this.store = store;
    state.blockConcurrencyWhile(async () => {
      if (!VAULT && !(await store.list()).length)
        for (const [path, content] of Object.entries(notes)) await store.create(path, content);
    });
    const vaults = Object.fromEntries(
      Object.values(CLIENTS).map((client) => [
        client,
        new Vault(store, (client === 'Gemini' ? SCOPE_GEMINI! : SCOPE).split(',')),
      ]),
    );
    if (Object.values(vaults).some((vault) => vault.isAllowed(`${INBOX}/x`)))
      throw new Error('INBOX must not be in a scope.'); // or unreviewed suggestions would pass for notes
    // Approving looks for the note in SCOPE, so a note outside it could be mistaken for another one.
    if (SCOPE_GEMINI?.split(',').some((entry) => !vaults.ChatGPT!.isAllowed(entry)))
      throw new Error('SCOPE_GEMINI must be inside SCOPE.');
    this.review = new Review(vaults.ChatGPT!, new WholeVault(store, INBOX), INBOX, store, async (all) => {
      return Object.entries(vaults).flatMap(([client, vault]) => {
        const sees = all.filter((note) => vault.isAllowed(note.path)).map((note) => note.path);
        const seen = this.storage.kv.get<{ started: string; used?: string }>(client);
        return seen ? [{ client, tools: toolNames(true), ...seen, sees }] : [];
      });
    });
    this.mcp = Object.fromEntries(
      Object.entries(vaults).map(([client, vault]) => [
        client,
        createMcpHandler(() =>
          createServer(
            vault,
            new Inbox(store, INBOX, client),
            async (system, question) => (await answerOf(bindings.AI, REVIEWER, system, question)).text,
          ),
        ),
      ]),
    );
  }

  /** Requests from AI tools, which can only read and suggest. */
  override async fetch(request: Request) {
    const client = request.headers.get(CLIENT_HEADER)!;
    if (!this.mcp[client]) return new Response('This AI tool can no longer connect.', { status: 403 }); // its scope was removed
    const text = await request.text();
    const now = new Date().toISOString();
    const seen = this.storage.kv.get<object>(client) ?? { started: now };
    this.storage.kv.put(client, { ...seen, ...(text.includes('"tools/call"') && { used: now }) });
    return this.mcp[client].fetch(new Request(request, { body: text || null }));
  }

  /** Requests from the user's dashboard, which can also change notes. Only for a checked login. */
  dashboard(method: string, action: string, text: string) {
    return answer(this.review, method, action, text);
  }

  /** Requests from the user's Mac, which can read and change everything. Only for a checked key. */
  sync(action: string, text: string) {
    return this.review.inOrder(() => answerSync(this.store, action, text));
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
    const { payload } = await jwtVerify(proof, keys, {
      issuer: TEAM_DOMAIN,
      audience: POLICY_AUD,
      algorithms: ['RS256'],
      requiredClaims: ['exp'],
    });
    return typeof payload.email === 'string' && payload.email.toLowerCase() === OWNER_EMAIL.toLowerCase();
  } catch (error) {
    console.warn('login refused:', error instanceof Error ? error.message : error);
    return false;
  }
}

function isMac(request: Request) {
  const [, key] = /^Bearer ([\w-]{43})$/.exec(request.headers.get('authorization') ?? '') ?? [];
  if (!key || !/^[0-9a-f]{64}$/.test(SYNC_KEY_HASH ?? '')) return false;
  return timingSafeEqual(Buffer.from(hash(key)), Buffer.from(SYNC_KEY_HASH!));
}

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const page = (details: ConsentDescription, handle: string) => `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Memoria</title>
<body style="font:17px/1.5 system-ui;max-width:26rem;margin:15vh auto;padding:0 1.5rem;background:#080b0a;color:#eef3f0">
<h1>Connect ${escape(details.clientName)}?</h1>
<p>${details.clientDomain ? `Published by <b>${escape(details.clientDomain)}</b>.` : 'This app registered itself, so its name is not verified.'}
Access goes to <b>${escape(details.redirectHost)}</b>.${details.redirectIsLoopback ? ' That is an app on your own computer.' : ''}</p>
<p>It can read your notes and suggest changes, but not edit them.</p>
<p><b>Only allow this if you just started it yourself.</b> Otherwise someone else could get your notes.</p>
<form method="post"><input type="hidden" name="handle" value="${escape(handle)}">
<button name="decision" value="approve">Allow</button> <button name="decision" value="deny">Deny</button></form></body></html>`;

const FILES = ['app.js', 'icon.svg', 'markdown.js', 'network.js', 'style.css'];

async function dashboard(request: Request, env: Env, path: string) {
  const send = (status: number, body: unknown) => Response.json(body, { status, headers: HEADERS });
  if (request.method === 'GET' && (path === '' || FILES.includes(path))) {
    const file = await env.ASSETS.fetch(`${PUBLIC_URL}/${path || 'index.html'}`);
    return new Response(file.body, {
      status: file.status,
      headers: { ...HEADERS, 'content-type': file.headers.get('content-type') ?? 'text/plain' },
    });
  }
  if (!path.startsWith('api/')) return send(404, { error: 'Not found.' });
  // Other websites open in the same browser must not be able to change anything.
  if (
    request.method !== 'GET' &&
    (request.headers.get('origin') !== PUBLIC_URL || request.headers.get('content-type') !== 'application/json')
  )
    return send(403, { error: 'Not allowed.' });
  const { status, body } = await env.MEMORIA.getByName(VAULT ?? 'main').dashboard(
    request.method,
    path.slice('api/'.length),
    await request.text(),
  );
  return send(status, body);
}

async function authorize(request: Request, oauth: OAuthHelpers) {
  if (request.method === 'POST') {
    const form = await request.formData();
    const handle = String(form.get('handle'));
    if (form.get('decision') !== 'approve')
      return new Response(null, { status: 302, headers: (await oauth.denyConsent(request, handle)).headers });
    const approved = await oauth.approveConsent(request, handle);
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: 'owner',
      metadata: {},
      scope: approved.request.scope,
      props: { client: CLIENTS[new URL(approved.request.redirectUri).host] },
    });
    approved.headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  }
  const asked = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(asked);
  if (!Object.hasOwn(CLIENTS, details.redirectHost))
    return new Response('Only known AI tools can connect.', { status: 403 });
  // Other apps receive their access through the same Google website, so for Gemini the website proves nothing.
  if (details.redirectHost === GOOGLE) {
    if (!isGemini(asked.clientId, asked.redirectUri))
      return new Response('Only known AI tools can connect.', { status: 403 });
    details.clientName = 'Gemini'; // its page calls it Google
  }
  const { handle, headers } = await oauth.beginConsent(asked);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(page(details, handle), { headers });
}

export default new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: {
    fetch(request: Request, env: Env, context: { props?: { client?: string } }) {
      const headers = new Headers(request.headers);
      headers.set(CLIENT_HEADER, context.props?.client ?? 'ChatGPT'); // connections from before this was saved are all ChatGPT's
      return env.MEMORIA.getByName(VAULT ?? 'main').fetch(new Request(request, { headers }));
    },
  },
  defaultHandler: {
    async fetch(request: Request, env: Env) {
      const { pathname } = new URL(request.url);
      if (pathname === '/' || pathname === '/app') return Response.redirect(`${PUBLIC_URL}/app/`, 302);
      if (pathname === '/apple-touch-icon.png') return env.ASSETS.fetch(`${PUBLIC_URL}${pathname}`); // phones fetch it without the login
      if (pathname.startsWith('/sync/') && request.method === 'POST') {
        if (!isMac(request)) return Response.json({}, { status: 401 });
        const { status, body } = await env.MEMORIA.getByName(VAULT ?? 'main').sync(
          pathname.slice('/sync/'.length),
          await request.text(),
        );
        return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
      }
      if (pathname !== '/authorize' && !pathname.startsWith('/app/')) return new Response('Not found', { status: 404 });
      if (!(await isOwner(request))) return new Response('Only the owner can open this page.', { status: 403 });
      if (pathname !== '/authorize') return dashboard(request, env, pathname.slice('/app/'.length));
      try {
        return await authorize(request, env.OAUTH_PROVIDER);
      } catch (error) {
        if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
        if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
          return new Response('This link has expired or the app could not be verified. Start again from the app.', {
            status: 400,
          });
        }
        throw error;
      }
    },
  },
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  // Registering would let anyone fill the storage, and the AI tools don't need it. The local check does.
  ...(isLocal && { clientRegistrationEndpoint: '/oauth/register' }),
  clientIdMetadataDocumentEnabled: true,
  clientIdMetadataDocumentFallback: {
    eligible: (id) => Object.hasOwn(CLIENTS, new URL(id).host) || (!!SCOPE_GEMINI && isGeminiId(id)),
  }, // copies for anyone would do the same
  refreshTokenIdleTTL: 30 * 24 * 60 * 60, // a connection ends when it hasn't been used for 30 days
  scopesSupported: ['mcp', 'offline_access'],
  requiredScopes: ['mcp'],
  resourceMetadata: { resource: `${PUBLIC_URL}/mcp`, authorization_servers: [PUBLIC_URL] },
});
