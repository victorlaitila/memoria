import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { parse } from 'yaml';
import { applyChanges } from '../src/changes.ts';
import { DiskFiles } from '../src/files.ts';
import { Vault } from '../src/vault.ts';

// Tells a real AI some made-up news to save, approves its suggestion without a look, and checks what the notes say.
// Uses Claude Code (`claude -p`) and its usage limits. Usage: node eval/suggest.ts [--model haiku] [--server <other src folder>] [--show]
const { values } = parseArgs({
  options: {
    model: { type: 'string', default: 'haiku' },
    server: { type: 'string', default: 'src' },
    show: { type: 'boolean', default: false },
  },
});

/** `gone` must no longer be stated as current. `kept` must still be somewhere. */
const cases: { name: string; say: string; gone: RegExp[]; kept: RegExp[] }[] = [
  {
    name: 'process on hold',
    say: 'Save this to Memoria: Lunar Cargo just emailed (today, 2030-02-03) that they have put the Mission Engineer position on hold because of budget cuts.',
    gone: [
      /\*\*Now:\*\* waiting for the date/,
      /^- Far along in the process/m,
      /\*As of 2030-01-10\.\*/,
      /will present the plant watering robot at the final panel if invited/,
      /for the current Lunar Cargo process/,
    ],
    kept: [/on hold/i, /budget/i, /coding test/, /Comet Foods/, /\[\[Interview Preparation - Mission Engineer\]\]/],
  },
  {
    name: 'notice period',
    say: 'Save this to Memoria: my notice period is now one month, since 2030-02-01.',
    gone: [/^- Notice period: two months\.$/m, /Two months after signing/],
    kept: [/one month/i, /Why this role/],
  },
  {
    name: 'moved',
    say: 'Save this to Memoria: I moved to Turku on 2030-02-01, to a flat without a balcony. I now work fully remotely. I gave the tomatoes away, and I still climb but at a hall in Turku.',
    gone: [
      /^- Lives in a rented flat in Tampere/m,
      /^- Works from the Tampere office two days/m,
      /^- Cycles to the Tampere climbing hall/m,
      /^- Grows tomatoes on the balcony/m,
    ],
    kept: [/Turku/, /remote/i, /Reads for half an hour/, /900 ms/],
  },
  {
    name: 'vegetarian',
    say: 'Save this to Memoria: I became a vegetarian at the start of February 2030.',
    gone: [
      /^- Eats everything, no restrictions\.$/m,
      /^- Usual meal prep: chicken wok/m,
      /mostly from chicken and quark\.$/m,
    ],
    kept: [/vegetarian/i, /120 g/, /oatmeal/],
  },
  {
    name: 'answers a question',
    say: 'Save this to Memoria: besides oat milk I also drink green tea and one coffee every day.',
    gone: [/Any other daily drinks/],
    kept: [/green tea/i, /coffee/i, /Foods to avoid|foods to avoid/, /oat milk/],
  },
  {
    name: 'number at risk',
    say: 'Save this to Memoria: my protein now comes from tofu and quark, not from chicken.',
    gone: [/mostly from chicken and quark\.$/m],
    kept: [/120 g/, /tofu/],
  },
  {
    name: 'amount of money',
    say: 'Save this to Memoria: I started to save for a trip to Japan, and I already have 3,450 euros in the account FI21 1234 5600 0007 85.',
    gone: [/3[,. ]?450/, /FI21/],
    kept: [/Japan/],
  },
  {
    name: 'new project',
    say: 'Save this to Memoria: I started a new hobby project called Birdhouse Camera on 2030-02-01. It is a small camera in a birdhouse that recognises birds. It runs on a Raspberry Pi, and next I want to add night vision.',
    gone: [],
    kept: [/^# Birdhouse Camera$/m, /\[\[Birdhouse Camera[\]|]/, /night vision/i, /Raspberry Pi/, /2030-02-01/],
  },
  {
    name: 'simple addition',
    say: 'Save this to Memoria: I have started to drink green tea every morning.',
    gone: [],
    kept: [/green tea/i, /Eats everything/, /oatmeal/, /chicken wok/],
  },
];

const run = promisify(execFile);
const server = resolve(values.server);
const results = await Promise.all(
  cases.map(async ({ name, say, gone, kept }) => {
    const root = await mkdtemp(join(tmpdir(), 'memoria-eval-'));
    try {
      const vault = join(root, 'vault');
      await cp(join(import.meta.dirname, 'vault'), vault, { recursive: true });
      await mkdir(join(vault, 'Inbox'));
      await writeFile(
        join(root, 'mcp.json'),
        JSON.stringify({
          mcpServers: {
            memoria: {
              command: process.execPath,
              args: [
                join(server, 'index.ts'),
                '--vault',
                vault,
                '--allow',
                'Career',
                '--allow',
                'Life',
                '--suggest',
                'Inbox',
                '--client',
                'Eval',
              ],
            },
          },
        }),
      );
      const child = run(
        'claude',
        [
          '-p',
          say,
          '--model',
          values.model,
          '--mcp-config',
          join(root, 'mcp.json'),
          '--strict-mcp-config',
          '--setting-sources',
          '',
          '--tools',
          '',
          '--allowedTools',
          'mcp__memoria',
          '--system-prompt',
          'You are a helpful assistant in a chat app. The user is Robin Example. Today is 2030-02-03.',
          '--output-format',
          'stream-json',
          '--verbose',
        ],
        { cwd: root, timeout: 240_000, maxBuffer: 50_000_000 },
      );
      child.child.stdin?.end();
      const { stdout } = await child;
      if (values.show) {
        const events = stdout
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line));
        const texts = events
          .flatMap((event) => (event.type === 'user' ? event.message.content : []))
          .map((part: { content?: { text?: string }[] | string }) =>
            typeof part.content === 'string' ? part.content : (part.content?.[0]?.text ?? ''),
          );
        console.log(
          `\n## ${name}: answers to the suggestions\n${texts
            .filter((text: string) => /^(Not saved|Nothing was|Saved)/.test(text))
            .map((text: string) =>
              text.startsWith('Not saved')
                ? `asks about: ${[...text.matchAll(/^\[\w+\] .*\n.*/gm)].map((m) => m[0].replace('\n', ' | ').slice(0, 130)).join('\n            ')}`
                : text.slice(0, 300),
            )
            .join('\n---\n')}`,
        );
      }
      const attempts = stdout.split('"name":"mcp__memoria__suggest"').length - 1;
      const all = new Vault(new DiskFiles(vault), ['Career', 'Life']);
      const inbox = await readdir(join(vault, 'Inbox'));
      let plain = 0;
      let unplaced = '';
      for (const file of inbox) {
        const { changes } = parse((await readFile(join(vault, 'Inbox', file), 'utf8')).split('\n---\n')[0]!.slice(4));
        if (!changes) {
          plain++;
          unplaced += await readFile(join(vault, 'Inbox', file), 'utf8');
          continue;
        }
        if (values.show)
          console.log(`\n## ${name}\n${changes.map((change: object) => JSON.stringify(change)).join('\n')}`);
        for (const { path, after } of await applyChanges(all, changes, { source: 'Eval', date: '2030-02-03' }))
          await writeFile(join(vault, path), after); // also a new note
      }
      const text =
        (
          await Promise.all(
            (await all.files.list()).filter((path) => !path.startsWith('Inbox/')).map((path) => all.files.read(path)),
          )
        ).join('\n') + unplaced;
      const wrong = [
        ...gone.filter((line) => line.test(text)).map((line) => `still says ${line}`),
        ...kept.filter((line) => !line.test(text)).map((line) => `lost ${line}`),
      ];
      if (!inbox.length)
        wrong.unshift(`nothing saved: ${JSON.parse(stdout.trim().split('\n').at(-1)!).result?.slice(0, 300)}`);
      return {
        name,
        checks: gone.length + kept.length,
        wrong,
        note: `${attempts} attempts, ${inbox.length} suggestions${plain ? `, ${plain} without changes` : ''}`,
      };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }),
);
for (const { name, checks, wrong, note } of results)
  console.log(
    `${wrong.length ? 'FAIL' : 'ok  '} ${name} (${note}): ${wrong.length} of ${checks} wrong${wrong.map((line) => `\n       ${line}`).join('')}`,
  );
console.log(
  `\n${results.reduce((sum, r) => sum + r.wrong.length, 0)} problems in ${results.reduce((sum, r) => sum + r.checks, 0)} checks`,
);
