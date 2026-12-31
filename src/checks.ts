import type { Change, FileChange } from './changes.ts';
import { diff, type Row } from './diff.ts';
import { codeOf } from './hash.ts';
import { words } from './search.ts';
import { frontmatterLength, linksIn, normalise, type Note } from './vault.ts';

/** `id` is the code with which an AI tool can confirm that this is right. */
export type Point = { id: string; text: string };
const point = (text: string): Point => ({ id: codeOf(text), text });
const unique = (texts: string[]) => [...new Set(texts)].map(point);

const bodyOf = (content: string) => content.slice(frontmatterLength(content)).replaceAll('\r\n', '\n');

/** Characters around a number to look for a word in. Searching the whole line would be slow for long ones. */
const NEARBY = 60;

const MONTH =
  /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/;

/** Numbers and dates with the words around them, which tell what they are about. */
function numbersIn(text: string) {
  const line = text
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/\[\[[^\]]*\]\]/g, ' ')
    .replace(/[*_`]/g, '');
  return [...line.matchAll(/(?<![\p{L}\d])\d+(?:[.,:/-]\d+)*(?!\d)/gu)].map((match) => ({
    number: match[0],
    before:
      /([\p{L}]+)[^\p{L}\d]*$/u.exec(line.slice(Math.max(0, match.index - NEARBY), match.index))?.[1]?.toLowerCase() ??
      '',
    after: /^[^\p{L}\d]*([\p{L}%€$£]+)/u.exec(line.slice(match.index + match[0].length))?.[1]?.toLowerCase() ?? '',
  }));
}

type Found = ReturnType<typeof numbersIn>[number] & { line: string };
const isDay = ({ before, after }: Found) => MONTH.test(before) || MONTH.test(after);

/** Whether a date got a new value: both are days of a month, and the lines are mostly about the same thing. */
function isNewDate(old: Found, added: Found) {
  if (!isDay(old) || !isDay(added)) return false;
  const about = (line: string) => words(line).filter((word) => !/^\d+$/.test(word) && !MONTH.test(word));
  const [was, now] = [about(old.line), new Set(about(added.line))];
  return was.length > 0 && was.filter((word) => now.has(word)).length * 2 >= was.length;
}

/** Links and numbers that were in the notes and are gone after the change. A number that got a new value is not lost. */
export function findLost(files: FileChange[]): Point[] {
  const rows = files.flatMap(({ before, after }) => diff(bodyOf(before), bodyOf(after)));
  const texts = (kinds: string[]) => rows.filter(({ kind }) => kinds.includes(kind)).map(({ text }) => text);
  const removed = texts(['remove']);
  const left = texts(['same', 'add']);
  const links = new Set(left.flatMap(linksIn).map(normalise));
  const inLine = (line: string) => numbersIn(line).map((found) => ({ ...found, line }));
  const added = texts(['add']).flatMap(inLine);
  const same = texts(['same']).flatMap(numbersIn);
  return unique([
    ...removed
      .flatMap(linksIn)
      .filter((link) => !links.has(normalise(link)))
      .map((link) => `The link [[${link}]] is no longer in the notes that change.`),
    ...removed
      .flatMap(inLine)
      .filter(
        (old) =>
          !added.some(
            (other) =>
              other.number === old.number ||
              (other.before === old.before && other.after === old.after) ||
              isNewDate(old, other),
          ) &&
          !same.some(
            (other) => other.number === old.number && (other.before === old.before || other.after === old.after),
          ),
      )
      .map(
        ({ number, line }) =>
          `"${number}" is no longer in the notes that change. It was in: ${line.trim().slice(0, 200)}`,
      ),
  ]);
}

/** Remarks like "As of 2030-01-10" about a whole section that got newer news. In a list item, the date is only about that item. */
export const findOldDates = (files: FileChange[], today: string): Point[] =>
  unique(
    files.flatMap(({ name, before, after }) => {
      const sections: Row[][] = [[]];
      for (const row of diff(bodyOf(before), bodyOf(after))) {
        if (row.kind !== 'remove' && /^#{1,6}\s/.test(row.text)) sections.push([]);
        sections.at(-1)!.push(row);
      }
      return sections.flatMap((rows) => {
        const news = rows
          .filter(({ kind }) => kind === 'add')
          .flatMap(({ text }) => text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [])
          .filter((date) => date <= today) // a plan for later says nothing about when the note was right
          .sort()
          .at(-1);
        const heading = rows.map(({ text }) => /^#{1,6}\s+(.*)$/.exec(text)?.[1]).find(Boolean);
        const place = !heading || heading === name ? name : `${name} > ${heading}`;
        return rows
          .filter(({ kind, text }) => kind === 'same' && !/^\s*(?:[-*+]|\d+[.)])\s/.test(text))
          .flatMap(({ text }) => /\bas of (\d{4}-\d{2}-\d{2})\b/i.exec(text)?.[1] ?? [])
          .filter((date) => news && date < news)
          .map(
            (date) =>
              `${place} says "as of ${date}", but now also has news from ${news}. Correct what is no longer right in that section, then change its date.`,
          );
      });
    }),
  );

const OPEN =
  /\b(?:no (?:answer|reply|response|decision)|not (?:yet )?(?:recorded|known|decided|answered)|waiting for|waits for|still open)\b/i;
const indentOf = (line: string) => line.length - line.trimStart().length;

/** Unchanged remarks that something is unanswered or waited for, under a list item that changed. The change often answers them. */
export const findOpen = (files: FileChange[]): Point[] =>
  unique(
    files.flatMap(({ before, after }) => {
      const rows = diff(bodyOf(before), bodyOf(after)).filter(({ kind, text }) => kind !== 'remove' && text.trim());
      return rows
        .filter(({ kind, text }, i) => {
          if (kind !== 'same' || !OPEN.test(text)) return false;
          let indent = indentOf(text);
          for (let above = i - 1; above >= 0 && indent; above--) {
            if (indentOf(rows[above]!.text) >= indent) continue;
            if (rows[above]!.kind === 'add') return true;
            indent = indentOf(rows[above]!.text);
          }
          return false;
        })
        .map(
          ({ text }) =>
            `The line above this one changed, so it may not be open any more: "${text.trim().slice(0, 300)}" If the news settles it, correct it.`,
        );
    }),
  );

/** Links in `text` that lead nowhere and weren't in `old`, given the names that the reader may know about. */
export function findBroken(text: string, old: string, names: string[]): Point[] {
  const known = new Set([...names, ...linksIn(old)].map(normalise));
  return unique(
    linksIn(text)
      .filter((link) => !known.has(normalise(link)))
      .map((link) => `Links to "${link}", which doesn't exist yet.`),
  );
}

/**
 * New notes that no other note links to. `after` has the notes that the AI tool can see, and its own text is looked at
 * separately, so the answer doesn't tell whether a hidden note already has the name.
 */
export const findUnlinked = (changes: Change[], after: Note[]): Point[] =>
  unique(
    changes
      .filter(({ action }) => action === 'create')
      .map(({ note }) => note)
      .filter((name) => {
        const others = [
          ...after.filter((note) => normalise(note.name) !== normalise(name)).map((note) => note.body),
          ...changes.filter((change) => normalise(change.note) !== normalise(name)).map((change) => change.text),
        ];
        return !others.some((text) => linksIn(text).some((link) => normalise(link) === normalise(name)));
      })
      .map((name) => `Nothing links to the new note "${name}".`),
  );

function isCard(text: string) {
  const digits = [...text.replace(/\D/g, '')].reverse().map(Number);
  return (
    digits.length >= 13 &&
    digits.length <= 19 &&
    digits.reduce((sum, digit, i) => sum + (i % 2 ? (digit * 2 > 9 ? digit * 2 - 9 : digit * 2) : digit), 0) % 10 === 0
  );
}

// AI tools send this text, so every repeated part has a limit. Without one, a made-up text could keep the search busy for minutes.
const SECRETS: [name: string, pattern: RegExp, isReal?: (text: string) => boolean][] = [
  ['a card number', /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, isCard],
  [
    'a bank account number',
    /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g,
    (text) => text.replace(/\D/g, '').length >= 10,
  ],
  ['a personal identity code', /\b\d{6}[-+A-FU-Y]\d{3}[0-9A-Z]\b/g],
  [
    'a password or code',
    /\b(?:password|passcode|passphrase|pin(?: code)?|salasana|api key|secret key|access token)\b\s{0,5}(?:is|on|:|=)\s{0,5}["'`]?(?=\S{0,200}\d)\S{4,}/gi,
  ],
  // With a digit, or ordinary names such as "sk-something-longer" would match too.
  ['a key', /\b(?:(?:sk|pk|gh[opsu]|github_pat|xox[abp])[-_](?=[\w-]{0,200}\d)[\w-]{16,}|AKIA[A-Z0-9]{16})/g],
  [
    'an ID, account or policy number',
    /\b(?:passport|identity card|id card|account|policy|insurance|passi|tili|vakuutus)[\s-]{0,5}(?:number|no\.?|nro|numero)?\s{0,5}(?:is|on|:|#)?\s{0,5}(?=[A-Z0-9-]{0,30}\d{5})[A-Z0-9][A-Z0-9-]{5,}/gi,
  ],
];

/** The kinds of private details that must not be stored at all. The details themselves are not repeated. */
export const findSecrets = (text: string) =>
  SECRETS.filter(([, pattern, isReal]) => [...text.matchAll(pattern)].some(([found]) => !isReal || isReal(found))).map(
    ([name]) => name,
  );

const MONEY =
  /(?:[€$£]\s?\d[\d.,]*(?:\s?[kKmM]\b)?|(?<![\d-])\d[\d., ]{0,20}(?:\s?[kKmM])?\s?(?:€|\$|£|(?:eur|euros?|euroa|usd|dollars?|gbp|pounds?|sek)\b))/gi;

/** Amounts of money, which only belong in the notes as rough goals. */
export const findMoney = (text: string): Point[] =>
  unique([...text.matchAll(MONEY)].map(([amount]) => `Mentions an amount of money: ${amount.trim()}.`));

/** The text that a change adds. */
export const addedIn = (files: FileChange[]) =>
  files
    .flatMap(({ before, after }) => diff(bodyOf(before), bodyOf(after)))
    .filter(({ kind }) => kind === 'add')
    .map(({ text }) => text)
    .join('\n');
