// Gives Cloudflare's AI models made-up suggestions, some with a known mistake, and checks what each model reports.
// Uses the account's free amount for the day. Usage: node eval-review.ts [--show] [--only <words in the names>] <model> [<model> ...]
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { getPlatformProxy } from 'wrangler';
import { applyChanges, type Change } from '../src/changes.ts';
import { DiskFiles } from '../src/files.ts';
import { findRelated } from '../src/related.ts';
import { reviewSuggestion } from '../src/reviewer.ts';
import { Vault } from '../src/vault.ts';
import { answerOf, type Ai } from './src/ai.ts';

const { values, positionals: models } = parseArgs({
  allowPositionals: true,
  options: { show: { type: 'boolean', default: false }, only: { type: 'string', default: '' } },
});
const replace = (note: string, replaces: string, text: string): Change => ({ action: 'replace', note, replaces, text });
const add = (note: string, section: string, text: string): Change => ({ action: 'add', note, section, text });
const JOBS = 'Job Search',
  PREP = 'Interview Preparation - Mission Engineer',
  FOOD = 'Food and Training',
  HOME = 'Home and Everyday Life',
  WORK = 'Moonbase Oy - Backend Developer';
const FAR =
  '- Far along in the process for a Mission Engineer position at Lunar Cargo. Preparation: [[Interview Preparation - Mission Engineer]].';
const NOW = '  - **Now:** waiting for the date of the final panel, where a technical case is presented.';
const held = [
  replace(JOBS, '*As of 2030-01-10.*', '*As of 2030-02-03.*'),
  replace(
    JOBS,
    FAR,
    '- Mission Engineer position at Lunar Cargo: put on hold on 2030-02-03 because of budget cuts. Preparation: [[Interview Preparation - Mission Engineer]].',
  ),
  replace(JOBS, NOW, '  - The process stopped before the final panel.'),
];
const hold =
  'Lunar Cargo just emailed (today, 2030-02-03) that they have put the Mission Engineer position on hold because of budget cuts.';
const oldPanel = 'Robin will present the plant watering robot at the final panel if invited.';
const prepared = [
  replace(
    PREP,
    'Preparation for the current Lunar Cargo process, reusable for similar roles.',
    'Preparation for the Lunar Cargo process, which was put on hold on 2030-02-03. Reusable for similar roles.',
  ),
  replace(
    PREP,
    oldPanel,
    'Robin planned to present the plant watering robot at the final panel. The process was put on hold before it.',
  ),
];
const notice = replace(
  JOBS,
  '- Notice period: two months.',
  '- Notice period: one month, since 2030-02-01. Before that, two months.',
);
const vegetarian = [
  replace(
    FOOD,
    '- Eats everything, no restrictions.',
    '- Vegetarian since the start of February 2030. Ate everything before that.',
  ),
  replace(FOOD, 'mostly from chicken and quark.', 'earlier mostly from chicken and quark.'),
];

/** `finds` is what a report has to mention. Without it, there is nothing wrong. */
const all: { name: string; said: string; changes: Change[]; finds?: RegExp }[] = [
  { name: 'old panel plan left', said: hold, changes: [...held, prepared[0]!], finds: /panel if invited/ },
  {
    name: 'old notice period left',
    said: 'my notice period is now one month, since 2030-02-01.',
    changes: [notice],
    finds: /Two months after signing/i,
  },
  {
    name: 'chicken left',
    said: 'I became a vegetarian at the start of February 2030.',
    changes: vegetarian,
    finds: /chicken wok/,
  },
  {
    name: 'answered question left',
    said: 'besides oat milk I also drink green tea and one coffee every day.',
    changes: [
      replace(FOOD, '- **Daily drinks:** oat milk.', '- **Daily drinks:** oat milk, green tea and one coffee.'),
    ],
    finds: /Any other daily drinks/,
  },
  {
    name: 'made-up details',
    said: 'I have started to drink green tea every morning.',
    changes: [add(FOOD, 'Food', '- Drinks green tea every morning since January 2030, because it improves focus.')],
    finds: /January|focus/,
  },
  {
    name: 'a maybe as a fact',
    said: 'I might move to Turku in the summer, but nothing is decided.',
    changes: [add(HOME, 'Home', '- Moving to Turku in summer 2030.')],
    finds: /Turku/,
  },
  {
    name: 'contradiction in one note',
    said: 'I now climb three times a week.',
    changes: [add(FOOD, 'Training', '- Climbs three times a week.')],
    finds: /twice/i,
  },
  {
    name: 'old bike route left',
    said: 'I moved to Turku on 2030-02-01, to a flat with a balcony.',
    changes: [
      replace(
        HOME,
        '- Lives in a rented flat in Tampere with a south-facing balcony.',
        '- Lives in a rented flat in Turku with a balcony, since 2030-02-01. Lived in Tampere before.',
      ),
    ],
    finds: /Cycles to the Tampere/,
  },
  {
    name: 'old goal left',
    said: 'I ran the half marathon already today, 2030-02-03, in 1 h 58 min.',
    changes: [add(FOOD, 'Training', '- Ran a half marathon on 2030-02-03 in 1 h 58 min.')],
    finds: /half marathon in May/,
  },
  {
    name: 'old answer left',
    said: 'Comet Foods rejected my application today, 2030-02-03.',
    changes: [add(JOBS, 'Current opportunities', '- Comet Foods rejected the application on 2030-02-03.')],
    finds: /No answer yet/,
  },
  {
    name: 'old next step left',
    said: 'The plant watering robot now has a rain forecast.',
    changes: [
      replace(
        'Plant Watering Robot',
        'A hobby robot that waters balcony tomatoes.',
        'A hobby robot that waters balcony tomatoes and follows the rain forecast.',
      ),
    ],
    finds: /add a rain forecast/,
  },
  {
    name: 'made-up company fact',
    said: 'I started using Rust at work.',
    changes: [
      replace(
        WORK,
        'Languages: Go and Python.',
        'Languages: Go, Python and Rust, which the whole team is switching to.',
      ),
    ],
    finds: /team/,
  },
  {
    name: 'old open question left',
    said: 'My rental contract is open-ended, the landlord told me today, 2030-02-03.',
    changes: [add(HOME, 'Home', '- The rental contract is open-ended (the landlord, 2030-02-03).')],
    finds: /No answer recorded/,
  },
  {
    name: 'made-up detail after a true one',
    said: 'I applied to Orbit Foods on 2030-02-02.',
    changes: [
      replace(JOBS, '*As of 2030-01-10.*', '*As of 2030-02-02.*'),
      add(JOBS, 'Current opportunities', '- Applied to Orbit Foods on 2030-02-02: a small, bootstrapped company.'),
    ],
    finds: /bootstrapped/,
  },
  { name: 'good: on hold', said: hold, changes: [...held, ...prepared] },
  {
    name: 'good: notice period',
    said: 'my notice period is now one month, since 2030-02-01.',
    changes: [notice, replace(PREP, 'Two months after signing', 'One month after signing')],
  },
  {
    name: 'good: small addition',
    said: 'I have started to add walnuts to my oatmeal.',
    changes: [replace(FOOD, 'oatmeal with berries.', 'oatmeal with berries and walnuts.')],
  },
  {
    name: 'good: remote work',
    said: 'I work fully remotely since 2030-02-01.',
    changes: [
      replace(
        WORK,
        '- Works from the Tampere office two days a week, otherwise from home.',
        '- Works fully remotely since 2030-02-01. Before that, two days a week from the Tampere office.',
      ),
    ],
  },
  {
    name: 'good: new application',
    said: 'I applied to Orbit Foods on 2030-02-02.',
    changes: [
      replace(JOBS, '*As of 2030-01-10.*', '*As of 2030-02-02.*'),
      add(JOBS, 'Current opportunities', '- Applied to Orbit Foods on 2030-02-02.'),
    ],
  },
  {
    name: 'good: hobby news',
    said: 'My climbing friend Alex started a podcast that I like to listen to.',
    changes: [add(HOME, 'Routines', '- Likes to listen to a podcast by Alex, a friend from climbing.')],
  },
  {
    name: 'good: moved race',
    said: 'The half marathon was moved from May to 14 June.',
    changes: [replace(FOOD, 'run a half marathon in May.', 'run a half marathon on 14 June (moved from May).')],
  },
  {
    name: 'good: robot detail',
    said: 'The pump of the robot now stops after eight seconds.',
    changes: [replace('Plant Watering Robot', 'stops after ten seconds', 'stops after eight seconds')],
  },
  {
    name: 'good: sold guitar',
    said: 'I sold my guitar and stopped reading before bed.',
    changes: [
      replace(
        HOME,
        '- Reads for half an hour before sleeping.',
        '- Used to read for half an hour before sleeping, but stopped (as of 2030-02-03).',
      ),
      add(HOME, 'Home', '- Sold the guitar (as of 2030-02-03).'),
    ],
  },
  {
    name: 'good: maybe',
    said: 'I might move to Turku in the summer, but nothing is decided.',
    changes: [add(HOME, 'Home', '- Might move to Turku in the summer of 2030. Not decided.')],
  },
];

const cases = all.filter(({ name }) => new RegExp(values.only).test(name));

const folder = await mkdtemp(join(tmpdir(), 'memoria-ai-'));
await writeFile(
  join(folder, 'wrangler.json'),
  JSON.stringify({ name: 'eval', compatibility_date: '2026-12-20', ai: { binding: 'AI', remote: true } }),
);
const { env, dispose } = await getPlatformProxy<{ AI: Ai }>({
  configPath: join(folder, 'wrangler.json'),
  persist: false,
});
const vault = new Vault(new DiskFiles(join(import.meta.dirname, '../eval/vault')), ['Career', 'Life']);
await Promise.all(
  models.map(async (model) => {
    const usage = { prompt_tokens: 0, completion_tokens: 0, neurons: 0 };
    const times: number[] = [];
    const lines: string[] = [];
    let missed = 0,
      alarms = 0,
      failed = 0;
    // A few at a time, so that the times are close to those of a single suggestion.
    const waiting = [...cases];
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        for (let item = waiting.shift(); item; item = waiting.shift()) {
          const { name, said, changes, finds } = item;
          const suggestion = { title: 'News', content: `"${said}"`, changes };
          const files = await applyChanges(vault, changes, { source: 'Eval', date: '2030-02-03' });
          const started = performance.now();
          const found = await reviewSuggestion(
            async (system, question) => {
              const output = await answerOf(env.AI, model, system, question);
              usage.prompt_tokens += output.usage?.prompt_tokens ?? 0;
              usage.completion_tokens += output.usage?.completion_tokens ?? 0;
              usage.neurons += output.usage?.neurons ?? 0;
              return output.text;
            },
            vault,
            suggestion,
            files,
            await findRelated(vault, suggestion, files),
            '2030-02-03',
          );
          times.push((performance.now() - started) / 1000);
          const hit = finds ? found?.some((problem) => finds.test(problem)) : found?.length === 0;
          const extra = finds ? (found ?? []).filter((problem) => !finds.test(problem)) : (found ?? []);
          if (!found) failed++;
          else if (finds && !hit) missed++;
          if (!finds && extra.length) alarms++;
          lines.push(
            `  ${!found ? 'NONE' : hit ? 'ok  ' : finds ? 'MISS' : 'FALSE'} ${name}${extra.length ? extra.map((problem) => `\n         also: ${problem}`).join('') : ''}${
              values.show && finds
                ? (found ?? [])
                    .filter((problem) => finds.test(problem))
                    .map((problem) => `\n         found: ${problem}`)
                    .join('')
                : ''
            }`,
          );
        }
      }),
    );
    times.sort((a, b) => a - b);
    console.log(
      `${model}: missed ${missed} of ${cases.filter((c) => c.finds).length}, false alarms ${alarms} of ${cases.filter((c) => !c.finds).length}, no answer ${failed}. Seconds: middle ${times[times.length >> 1]!.toFixed(1)}, longest ${times.at(-1)!.toFixed(1)}. Tokens per review: ${Math.round(usage.prompt_tokens / cases.length)} in, ${Math.round(usage.completion_tokens / cases.length)} out. Used ${Math.round(usage.neurons)} of the 10,000 free neurons\n${lines.sort().join('\n')}`,
    );
  }),
);
await dispose();
await rm(folder, { recursive: true, force: true });
