// Signs in the way ChatGPT does, then uses every tool. Usage: node check.ts <address>
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

const base = process.argv[2] ?? 'http://localhost:4760';
const redirect = 'https://example.com/callback';
const json = async (response: Response) => { assert.ok(response.ok, `${response.status} ${await response.clone().text()}`); return response.json() as Promise<any>; };

const refused = await fetch(`${base}/mcp`, { method: 'POST', body: '{}' });
assert.equal(refused.status, 401);
assert.match(refused.headers.get('www-authenticate') ?? '', /resource_metadata=/);
assert.equal((await fetch(`${base}/mcp`, { method: 'POST', body: '{}', headers: { Authorization: 'Bearer made-up' } })).status, 401);

const server = await json(await fetch(`${base}/.well-known/oauth-authorization-server`));
const client = await json(await fetch(server.registration_endpoint, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ client_name: 'Check <script>', redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }),
}));
const verifier = randomBytes(32).toString('base64url');
const ask = (uri: string) => `${server.authorization_endpoint}?${new URLSearchParams({
  response_type: 'code', client_id: client.client_id, redirect_uri: uri, scope: 'mcp offline_access', state: 's1', resource: `${base}/mcp`,
  code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
})}`;
assert.equal((await fetch(ask('https://evil.example/'), { redirect: 'manual' })).status, 400);

const shown = await fetch(ask(redirect));
const html = await shown.text();
assert.ok(shown.ok && !html.includes('<script>'), html);
const form = new URLSearchParams({ handle: /name="handle" value="([^"]+)"/.exec(html)![1]!, decision: 'approve' });
const approve = (cookie: string) => fetch(ask(redirect), { method: 'POST', body: form, redirect: 'manual', headers: { Cookie: cookie, Origin: base } });
assert.equal((await approve('')).status, 400); // a forged approval from another browser
const approved = await approve(shown.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '));
assert.equal(approved.status, 302, await approved.text());
const code = new URL(approved.headers.get('location')!).searchParams.get('code')!;
const exchange = (fields: Record<string, string>) => fetch(server.token_endpoint, { method: 'POST', body: new URLSearchParams({ client_id: client.client_id, ...fields }) }).then(json);
const first = await exchange({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier });
const { access_token } = await exchange({ grant_type: 'refresh_token', refresh_token: first.refresh_token });
console.log('sign-in and renewal work');

const call = async (method: string, params: object) => {
  const started = performance.now();
  const response = await fetch(`${base}/mcp`, {
    method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' },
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
