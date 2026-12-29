import { createHash } from 'node:crypto';
import type { FileChange } from './changes.ts';
import { diff } from './diff.ts';
import { frontmatterLength, normalise } from './vault.ts';

/** `id` is the code with which an AI tool can confirm that this is right. */
export type Point = { id: string; text: string };
const point = (text: string): Point => ({ id: createHash('sha256').update(text).digest('hex').slice(0, 6), text });
const unique = (texts: string[]) => [...new Set(texts)].map(point);

const bodyOf = (content: string) => content.slice(frontmatterLength(content)).replaceAll('\r\n', '\n');
export const linksIn = (text: string) => [...text.matchAll(/\[\[([^\]|#]+)/g)].map((match) => match[1]!.trim());

/** Numbers and dates with the words around them, which tell what they are about. */
function numbersIn(text: string) {
  const line = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/\[\[[^\]]*\]\]/g, ' ').replace(/[*_`]/g, '');
  return [...line.matchAll(/(?<![\p{L}\d])\d+(?:[.,:/-]\d+)*(?!\d)/gu)].map((match) => ({
    number: match[0],
    before: /([\p{L}]+)[^\p{L}\d]*$/u.exec(line.slice(0, match.index))?.[1]?.toLowerCase() ?? '',
    after: /^[^\p{L}\d]*([\p{L}%€$£]+)/u.exec(line.slice(match.index + match[0].length))?.[1]?.toLowerCase() ?? '',
  }));
}

/** Links and numbers that were in the notes and are gone after the change. A number that got a new value is not lost. */
export function findLost(files: FileChange[]): Point[] {
  const rows = files.flatMap(({ before, after }) => diff(bodyOf(before), bodyOf(after)));
  const texts = (kinds: string[]) => rows.filter(({ kind }) => kinds.includes(kind)).map(({ text }) => text);
  const removed = texts(['remove']);
  const left = texts(['same', 'add']);
  const links = new Set(left.flatMap(linksIn).map(normalise));
  const added = texts(['add']).flatMap(numbersIn);
  const same = texts(['same']).flatMap(numbersIn);
  return unique([
    ...removed.flatMap(linksIn).filter((link) => !links.has(normalise(link))).map((link) => `The link [[${link}]] is no longer in the notes that change.`),
    ...removed.flatMap((line) =>
      numbersIn(line)
        .filter(({ number, before, after }) =>
          !added.some((other) => other.number === number || (other.before === before && other.after === after))
          && !same.some((other) => other.number === number && (other.before === before || other.after === after)))
        .map(({ number }) => `"${number}" is no longer in the notes that change. It was in: ${line.trim().slice(0, 200)}`)),
  ]);
}

/** Links in `text` that lead nowhere and weren't in `old`, given the names that the reader may know about. */
export function findBroken(text: string, old: string, names: string[]): Point[] {
  const known = new Set([...names, ...linksIn(old)].map(normalise));
  return unique(linksIn(text).filter((link) => !known.has(normalise(link)) && !known.has(normalise(link.split('/').at(-1)!))).map((link) => `Links to "${link}", which doesn't exist yet.`));
}

/** New notes that nothing links to. */
export const findUnlinked = (files: FileChange[]): Point[] => {
  const links = new Set(files.flatMap(({ after }) => linksIn(after)).map(normalise));
  return unique(files.filter(({ before, name }) => !before && !links.has(normalise(name))).map(({ name }) => `Nothing links to the new note "${name}".`));
};

function isCard(text: string) {
  const digits = [...text.replace(/\D/g, '')].reverse().map(Number);
  return digits.length >= 13 && digits.length <= 19 && digits.reduce((sum, digit, i) => sum + (i % 2 ? (digit * 2 > 9 ? digit * 2 - 9 : digit * 2) : digit), 0) % 10 === 0;
}

const SECRETS: [name: string, pattern: RegExp, isReal?: (text: string) => boolean][] = [
  ['a card number', /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, isCard],
  ['a bank account number', /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g, (text) => text.replace(/\D/g, '').length >= 10],
  ['a personal identity code', /\b\d{6}[-+A-FU-Y]\d{3}[0-9A-Z]\b/g],
  ['a password or code', /\b(?:password|passcode|passphrase|pin(?: code)?|salasana|api key|secret key|access token)\b\s*(?:is|on|:|=)\s*["'`]?(?=\S*\d)\S{4,}/gi],
  ['a key', /\b(?:sk|pk|ghp|gho|xox[abp]|AKIA)[-_]?[A-Za-z0-9_-]{16,}/g],
  ['an ID, account or policy number', /\b(?:passport|identity card|id card|account|policy|insurance|passi|tili|vakuutus)[\s-]*(?:number|no\.?|nro|numero)?\s*(?:is|on|:|#)?\s*(?=[A-Z0-9-]*\d{5})[A-Z0-9][A-Z0-9-]{5,}/gi],
];

/** The kinds of private details that must not be stored at all. The details themselves are not repeated. */
export const findSecrets = (text: string) =>
  SECRETS.filter(([, pattern, isReal]) => [...text.matchAll(pattern)].some(([found]) => !isReal || isReal(found))).map(([name]) => name);

const MONEY = /(?:[€$£]\s?\d[\d.,]*(?:\s?[kKmM]\b)?|(?<![\d-])\d[\d., ]*(?:\s?[kKmM])?\s?(?:€|\$|£|(?:eur|euros?|euroa|usd|dollars?|gbp|pounds?|sek)\b))/gi;

/** Amounts of money, which only belong in the notes as rough goals. */
export const findMoney = (text: string): Point[] => unique([...text.matchAll(MONEY)].map(([amount]) => `Mentions an amount of money: ${amount.trim()}.`));

/** The text that a change adds. */
export const addedIn = (files: FileChange[]) => files.flatMap(({ before, after }) => diff(bodyOf(before), bodyOf(after))).filter(({ kind }) => kind === 'add').map(({ text }) => text).join('\n');
