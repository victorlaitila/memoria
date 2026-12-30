// Lets Gemini ask to connect, and prints the ID and secret to give it. Running it again replaces the secret.
// Usage: node add-gemini.ts <the redirect address that Gemini shows>
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { hash } from '../src/hash.ts';
import { GEMINI_ID, GOOGLE } from './src/gemini.ts';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { 'persist-to': { type: 'string' } } });
// The whole address has to match later, because other apps have addresses on the same website.
const address = new RegExp(`^https://${GOOGLE.replaceAll('.', '\\.')}/[ar]/[\\w-][\\w.-]*$`);
if (!positionals.length || !positionals.every((given) => address.test(given))) {
  console.error(`Give the whole address that Gemini shows, such as https://${GOOGLE}/r/something.`);
  process.exit(1);
}

const secret = randomBytes(32).toString('base64url');
// The same record that the sign-in library's createClient() saves.
const client = {
  clientId: GEMINI_ID,
  clientName: 'Gemini',
  clientSecret: hash(secret),
  redirectUris: positionals,
  grantTypes: ['authorization_code', 'refresh_token'],
  responseTypes: ['code'],
  registrationDate: Math.floor(Date.now() / 1000),
  tokenEndpointAuthMethod: 'client_secret_basic',
};
const where = values['persist-to'] ? ['--local', '--persist-to', values['persist-to']] : ['--remote'];
const { status } = spawnSync(
  'npx',
  ['wrangler', 'kv', 'key', 'put', `client:${GEMINI_ID}`, JSON.stringify(client), '--binding', 'OAUTH_KV', ...where],
  { cwd: import.meta.dirname, stdio: ['ignore', 'ignore', 'inherit'] },
);
if (status !== 0) process.exit(1);
console.log(`Client ID: ${GEMINI_ID}\nClient secret: ${secret}\n\nThe secret is shown only now.`);
