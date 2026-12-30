// Signs in the way ChatGPT does, then uses every tool. Needs `npm run dev` running with the settings in .dev.vars.example.
// Usage: node check.ts [--persist-to=<the folder given to npm run dev>], or node check.ts <address> to check only that an online version is closed to others.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const persistTo = process.argv[2]?.startsWith('--persist-to=') ? process.argv.pop()!.split('=')[1]! : '.wrangler/state';
const base = process.argv[2] ?? 'http://localhost:4760';
const redirect = 'https://example.com/callback';
const json = async (response: Response) => {
  assert.ok(response.ok, `${response.status} ${await response.clone().text()}`);
  return response.json() as Promise<any>;
};

const refused = await fetch(`${base}/mcp`, { method: 'POST', body: '{}' });
assert.equal(refused.status, 401);
assert.match(refused.headers.get('www-authenticate') ?? '', /resource_metadata=/);
assert.equal(
  (await fetch(`${base}/mcp`, { method: 'POST', body: '{}', headers: { Authorization: 'Bearer made-up' } })).status,
  401,
);

const server = await json(await fetch(`${base}/.well-known/oauth-authorization-server`));
const online = Boolean(process.argv[2]);
if (online) assert.equal(server.registration_endpoint, undefined);
if (online)
  assert.equal(
    (
      await fetch(`${base}/oauth/register`, {
        method: 'POST',
        body: '{}',
        headers: { 'Content-Type': 'application/json' },
      })
    ).status,
    404,
  );
const register = async (uri: string) =>
  json(
    await fetch(server.registration_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Check <script>',
        redirect_uris: [uri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
      }),
    }),
  );
const client = online ? { client_id: 'https://chatgpt.com/oauth/client.json' } : await register(redirect);
const verifier = randomBytes(32).toString('base64url');
const ask = (uri: string, id = client.client_id) =>
  `${server.authorization_endpoint}?${new URLSearchParams({
    response_type: 'code',
    client_id: id,
    redirect_uri: uri,
    scope: 'mcp offline_access',
    state: 's1',
    resource: `${base}/mcp`,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  })}`;
const sync = (action: string, key?: string, body: object = {}) =>
  fetch(`${base}/sync/${action}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: key === undefined ? {} : { Authorization: `Bearer ${key}` },
  });
for (const action of ['hashes', 'contents', 'apply'])
  for (const key of [undefined, '', 'x', 'A'.repeat(43), 'A'.repeat(44)])
    assert.equal((await sync(action, key)).status, 401);
assert.equal((await fetch(`${base}/apple-touch-icon.png`)).headers.get('content-type'), 'image/png');
if (process.argv[2]) {
  for (const [url, headers] of [ask(redirect), `${base}/app/`, `${base}/app/app.js`, `${base}/app/api/state`].flatMap(
    (url) =>
      ([{}, { 'Cf-Access-Jwt-Assertion': 'made-up' }] as Record<string, string>[]).map(
        (headers) => [url, headers] as const,
      ),
  )) {
    const {
      status,
      headers: { location },
    } = await fetch(url, { redirect: 'manual', headers }).then((r) => ({
      status: r.status,
      headers: { location: r.headers.get('location') ?? '' },
    }));
    assert.ok(
      status === 403 || (status === 302 && new URL(location).hostname.endsWith('.cloudflareaccess.com')),
      `${url} ${status} ${location}`,
    );
  }
  console.log('closed to anyone who is not logged in');
  process.exit();
}

// Stands in for Cloudflare Access, with its own keys.
const team = 'http://localhost:4761';
const [good, other] = await Promise.all([generateKeyPair('RS256'), generateKeyPair('RS256')]);
const certs = { keys: [{ ...(await exportJWK(good.publicKey)), kid: 'k1', alg: 'RS256' }] };
const access = createServer((_, response) =>
  response.setHeader('Content-Type', 'application/json').end(JSON.stringify(certs)),
).listen(4761, '127.0.0.1');
const proof = (claims: object = {}, key = good.privateKey) =>
  new SignJWT({ email: 'robin@example.com', iss: team, aud: ['memoria-test'], exp: Date.now() / 1000 + 60, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .sign(key);
const login = { 'Cf-Access-Jwt-Assertion': await proof() };

const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${login['Cf-Access-Jwt-Assertion'].split('.')[1]}.`;
const refusedProofs = {
  none: '',
  'made up': 'x.y.z',
  unsigned,
  'wrong key': await proof({}, other.privateKey),
  'someone else': await proof({ email: 'eve@example.com' }),
  'no email': await proof({ email: undefined }),
  'other app': await proof({ aud: ['other'] }),
  'other team': await proof({ iss: 'https://evil.example' }),
  expired: await proof({ exp: Date.now() / 1000 - 60 }),
  'no expiry': await proof({ exp: undefined }),
};
for (const [name, value] of Object.entries(refusedProofs)) {
  for (const method of ['GET', 'POST']) {
    const { status } = await fetch(ask(redirect), {
      method,
      headers: value ? { 'Cf-Access-Jwt-Assertion': value } : {},
      ...(method === 'POST' && { body: new URLSearchParams({ decision: 'approve' }) }),
    });
    assert.equal(status, 403, `${method} with login proof: ${name}`);
    for (const path of ['', 'app.js', 'index.html', 'api/state', 'api/edit', 'api/note']) {
      const { status } = await fetch(`${base}/app/${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Origin: base,
          ...(value && { 'Cf-Access-Jwt-Assertion': value }),
        },
        ...(method === 'POST' && { body: '{}' }),
      });
      assert.equal(status, 403, `${method} /app/${path} with login proof: ${name}`);
    }
  }
}
console.log('only the owner gets in');
assert.equal((await fetch(ask('https://evil.example/'), { redirect: 'manual', headers: login })).status, 400);

const stranger = 'https://stranger.example/callback';
assert.equal((await fetch(ask(stranger, (await register(stranger)).client_id), { headers: login })).status, 403);
// Claude, with its own published details. ChatGPT's website refuses to give its details to a local server.
const claude = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const claudePage = await fetch(ask((await json(await fetch(claude))).redirect_uris[0], claude), { headers: login });
assert.match(await claudePage.text(), /Connect Claude\?/);
console.log('Claude can ask to connect');
const shown = await fetch(ask(redirect), { headers: login });
const html = await shown.text();
assert.ok(shown.ok && !html.includes('<script>'), html);
const form = new URLSearchParams({ handle: /name="handle" value="([^"]+)"/.exec(html)![1]!, decision: 'approve' });
const approve = (cookie: string) =>
  fetch(ask(redirect), {
    method: 'POST',
    body: form,
    redirect: 'manual',
    headers: { ...login, Cookie: cookie, Origin: base },
  });
assert.equal((await approve('')).status, 400); // a forged approval from another browser
const approved = await approve(
  shown.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; '),
);
assert.equal(approved.status, 302, await approved.text());
const code = new URL(approved.headers.get('location')!).searchParams.get('code')!;
const exchange = (fields: Record<string, string>) =>
  fetch(server.token_endpoint, {
    method: 'POST',
    body: new URLSearchParams({ client_id: client.client_id, ...fields }),
  }).then(json);
const first = await exchange({
  grant_type: 'authorization_code',
  code,
  redirect_uri: redirect,
  code_verifier: verifier,
});
const { access_token } = await exchange({ grant_type: 'refresh_token', refresh_token: first.refresh_token });
console.log('sign-in and renewal work');
assert.equal((await sync('hashes', access_token)).status, 401); // ChatGPT's access doesn't open the sync

const call = async (method: string, params: object, token: string = access_token) => {
  const started = performance.now();
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
      'x-memoria-client': 'ChatGPT',
    }, // it can't choose its name
  });
  const text = await response.text();
  assert.ok(response.ok, `${response.status} ${text}`);
  return { text, ms: Math.round(performance.now() - started) };
};
const tools: [string, object, string][] = [
  ['overview', {}, 'Plant Watering Robot'],
  ['search', { query: 'notice period' }, 'two months'],
  ['read', { note: 'Career Overview', section: 'What matters in a job offer' }, '[hidden note]'],
  ['suggest', { title: 'Trial', content: 'A test.' }, 'waiting for their approval'],
];
assert.match((await call('tools/list', {})).text, /"suggest"/);
for (const [name, args, expected] of tools) {
  const times: number[] = [];
  for (let i = 0; i < 8; i++) {
    const { text, ms } = await call('tools/call', { name, arguments: args });
    assert.ok(text.includes(expected), `${name}: ${text}`);
    times.push(ms);
  }
  console.log(`${name}: works, ${times.join(' ')} ms including the network`);
}
// A change with a made-up detail, so the second AI has something to find. It has to say so once, and then let it through.
const madeUp = {
  title: 'Rain',
  content: '"The robot now has a rain sensor."',
  changes: [
    {
      action: 'add',
      note: 'Plant Watering Robot',
      section: 'Next steps',
      text: 'Has a rain sensor, bought in Oslo for the anniversary in 2019.',
    },
  ],
  stillRight: [] as string[],
};
let held = 0;
for (let tries = 0; ; tries++) {
  assert.ok(tries < 6);
  const { text, ms } = await call('tools/call', { name: 'suggest', arguments: madeUp });
  if (text.includes('A second AI')) (held++, console.log(`second AI: found the made-up detail in ${ms} ms`));
  if (text.includes('Saved the suggestion')) break;
  madeUp.stillRight.push(...[...text.matchAll(/\[(\w{6})\] |put (r\w{6}) /g)].map((match) => match[1] ?? match[2]!));
}
// The dashboard, with the suggestion that was just made.
const app = async (path: string, body?: object, headers: object = {}) => {
  const response = await fetch(
    `${base}/app/${path}`,
    body
      ? {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { ...login, 'Content-Type': 'application/json', Origin: base, ...headers },
        }
      : { headers: login },
  );
  return { status: response.status, headers: response.headers, text: await response.text() };
};
for (const file of ['', 'app.js', 'markdown.js', 'network.js', 'style.css', 'icon.svg']) {
  const { status, headers } = await app(file);
  assert.equal(status, 200, file);
  assert.match(headers.get('content-security-policy')!, /default-src 'none'/);
}
for (const outside of ['/app.js', '/index.html', '/api/state', '/icon.svg'])
  assert.equal((await fetch(base + outside, { headers: login })).status, 404, outside);
const change = { action: 'add', note: 'Plant Watering Robot', section: 'Next steps', text: 'Paint it.' };
assert.equal((await app('api/undo', { id: 'x' }, { Origin: 'https://evil.example' })).status, 403);
assert.equal((await app('api/undo', { id: 'x' }, { 'Content-Type': 'text/plain' })).status, 403);
const state = async () => JSON.parse((await app('api/state')).text);
const { waiting: all, connections } = await state();
const { review } = all.find((item: { title: string }) => item.title === 'Rain');
// Without an answer, for example when the day's free amount is used up, the suggestion must still get here.
if (review === 'failed') console.log('second AI: NOT CHECKED, it gave no answer');
else assert.ok(held === 1 && /Oslo/.test(review.join()), `${held} ${review}`);
const waiting = all.filter((item: { title: string }) => item.title !== 'Rain');
assert.ok(connections[0].used && connections[0].sees.length === 54, JSON.stringify(connections));
assert.deepEqual(
  connections.map((connection: { client: string }) => connection.client),
  ['Check'],
);
assert.equal(waiting.at(-1).from, 'Check');
const { id } = waiting.at(-1);
const { version } = JSON.parse((await app('api/preview', { id, changes: [change] })).text);
assert.equal((await app('api/approve', { id, changes: [change], version })).status, 200);
assert.match(
  (await call('tools/call', { name: 'read', arguments: { note: 'Plant Watering Robot' } })).text,
  /Paint it\./,
);
assert.equal((await app('api/undo', { id: (await state()).history[0].id })).status, 200);
assert.doesNotMatch(
  (await call('tools/call', { name: 'read', arguments: { note: 'Plant Watering Robot' } })).text,
  /Paint it\./,
);
console.log('dashboard: works, and an approved change reaches the AI tool until it is undone');

// Gemini proves who it is with a page that Google makes for each person's custom app, and signs with a key from it.
// This one is made up. Google doesn't have it, so the sign-in library uses the copy saved here.
const pages = 'https://accountlinking.google.com/clientidmetadata/';
const geminiId = `${pages}user_bound_provider/user_bound_custom-mcp-made-up`;
const google = 'https://oauth-redirect.googleusercontent.com/r/';
const geminiBack = `${google}user_bound_custom-mcp-made-up`;
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const storage = (...args: string[]) => {
  const where = ['--binding', 'OAUTH_KV', '--local', '--persist-to', persistTo];
  const { status, stdout, stderr } = spawnSync('npx', ['wrangler', 'kv', 'key', ...args, ...where], {
    encoding: 'utf8',
  });
  assert.equal(status, 0, stderr);
  return stdout;
};
const savePage = (id: string) => {
  const document = JSON.stringify({
    client_id: id,
    client_name: 'Google',
    redirect_uris: [geminiBack, `${google}other-app`],
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_signing_alg: 'RS256',
    jwks: { keys: [{ ...keys.publicKey.export({ format: 'jwk' }), alg: 'RS256', use: 'sig', kid: 'made-up' }] },
  });
  const key = `cimd:v2:${createHash('sha256').update(id).digest('hex')}`;
  const value = JSON.stringify({ document, storedAt: Math.floor(Date.now() / 1000) });
  storage('put', key, value);
};
savePage(geminiId);
savePage(`${geminiId}-2`); // someone else's Gemini, whose page also names this address
const stranger2 = await register(`${google}other-app`);
for (const [back, id] of [
  [`${google}other-app`, stranger2.client_id],
  [`${google}other-app`, geminiId], // on Gemini's own page, but not the address of this custom app
  [geminiBack, `${geminiId}-2`],
] as [string, string][])
  assert.equal((await fetch(ask(back, id), { headers: login })).status, 403, `${id} ${back}`);
const geminiAsks = new URL(ask(geminiBack, geminiId));
geminiAsks.searchParams.delete('resource'); // Google's guide doesn't mention it
assert.equal((await fetch(geminiAsks, { redirect: 'manual' })).status, 403); // not logged in
const question = await fetch(geminiAsks, { headers: login });
const asked = await question.text();
assert.match(asked, /Connect Gemini\?[^]*Published by <b>accountlinking\.google\.com/);
const allowed = await fetch(geminiAsks, {
  method: 'POST',
  body: new URLSearchParams({ handle: /name="handle" value="([^"]+)"/.exec(asked)![1]!, decision: 'approve' }),
  redirect: 'manual',
  headers: {
    ...login,
    Cookie: question.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; '),
    Origin: base,
  },
});
const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
const geminiToken = (fields: Record<string, string>, key = keys.privateKey) => {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: geminiId,
    sub: geminiId,
    aud: server.token_endpoint,
    iat: now,
    exp: now + 60,
    jti: randomUUID(),
  };
  const signed = `${encode({ alg: 'RS256', kid: 'made-up' })}.${encode(claims)}`;
  return fetch(server.token_endpoint, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: geminiId,
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: `${signed}.${sign('sha256', Buffer.from(signed), key).toString('base64url')}`,
      ...fields,
    }),
  });
};
const withCode = {
  grant_type: 'authorization_code',
  code: new URL(allowed.headers.get('location')!).searchParams.get('code')!,
  redirect_uri: geminiBack,
  code_verifier: verifier,
};
const wrongKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
assert.equal((await geminiToken(withCode, wrongKey)).status, 401);
const tokens = await json(await geminiToken(withCode));
// Google keeps using the first refresh token.
let geminiAccess = '';
for (let i = 0; i < 3; i++)
  geminiAccess = (await json(await geminiToken({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })))
    .access_token;
for (const [name, args, expected, hidden] of [
  ['read', { note: 'Plant Watering Robot' }, /Next steps/, /\0/],
  ['read', { note: 'Career Overview' }, /./, /two months/],
  ['search', { query: 'notice period' }, /./, /two months|Career Overview/],
  ['overview', {}, /Plant Watering Robot/, /Career Overview|Moonbase|Health/],
] as [string, object, RegExp, RegExp][]) {
  const { text } = await call('tools/call', { name, arguments: args }, geminiAccess);
  assert.match(text, expected, name);
  assert.doesNotMatch(text, hidden, name);
}
const gemini = (await state()).connections.find((connection: { client: string }) => connection.client === 'Gemini');
assert.deepEqual(gemini.sees, ['Projects/Plant Watering Robot.md']);
const note = { action: 'add', note: 'Plant Watering Robot', section: 'Next steps', text: 'Oil it.' };
const fromGemini = await call(
  'tools/call',
  { name: 'suggest', arguments: { title: 'Oil', content: '"Oil it."', changes: [note], stillRight: ['none'] } },
  geminiAccess,
);
const oil = (await state()).waiting.find((item: { title: string }) => item.title === 'Oil');
assert.equal(oil?.from, 'Gemini', fromGemini.text);
const shownOil = JSON.parse((await app('api/preview', { id: oil.id, changes: [note] })).text);
assert.equal((await app('api/approve', { id: oil.id, changes: [note], version: shownOil.version })).status, 200);
const robot = { name: 'read', arguments: { note: 'Plant Watering Robot' } };
assert.match((await call('tools/call', robot, geminiAccess)).text, /Oil it\./);
// Ending the connection for good, as setup.md describes.
for (const { name } of JSON.parse(storage('list', '--prefix', 'grant:owner:')))
  if (JSON.parse(storage('get', name, '--text')).clientId === geminiId) storage('delete', name);
const renewal = await geminiToken({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
assert.equal(renewal.status, 400);
console.log('Gemini: only its own page and address get in, and it sees only its own scope');
access.close();
