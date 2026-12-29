import type { Note, Section } from './vault.ts';

export type Hit = { note: Note; section: Section; excerpt: string };

const STOPWORDS = new Set(
  (
    'a an and any are as at be been but by can could did do does for from had has have how i in into is it its me my ' +
    'of on or our should so some tell that the their them they this to us user was we were what when where which who ' +
    'why will with would you your'
  ).split(' '),
);
const EXCERPT_LENGTH = 400;
const HEADING_WEIGHT = 3;
/** Sources are evidence that can be outdated; the notes built from them should come first. */
const SOURCE_WEIGHT = 0.3;

export const words = (value: string) =>
  (
    value
      .normalize('NFC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).filter((w) => !STOPWORDS.has(w));

/** 1 for the same word, 0.5 for a likely inflection (skill/skills, travel/travelling), otherwise 0. */
export function similarity(a: string, b: string) {
  if (a === b) return 1;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.length - short.length <= 4 && long.startsWith(short) ? 0.5 : 0;
}

function excerptOf(text: string, terms: string[]) {
  if (text.length <= EXCERPT_LENGTH) return text;
  const lines = text.split('\n').filter((line) => line.trim());
  const scores = lines.map((line) => {
    const found = words(line);
    return terms.filter((term) => found.some((word) => similarity(term, word) > 0)).length;
  });
  let from = scores.indexOf(Math.max(...scores));
  let to = from + 1;
  let length = lines[from]!.length;
  while (to < lines.length && length + lines[to]!.length < EXCERPT_LENGTH) length += lines[to++]!.length + 1;
  while (from > 0 && length + lines[from - 1]!.length < EXCERPT_LENGTH) length += lines[--from]!.length + 1;
  const cut = lines.slice(from, to).join('\n').slice(0, EXCERPT_LENGTH);
  return `${from > 0 ? '… ' : ''}${cut}${to < lines.length || cut.length < length ? ' …' : ''}`;
}

/** BM25 over note sections, where words in names, headings, aliases and tags count more. */
export function search(notes: Note[], query: string, limit: number): Hit[] {
  const terms = [...new Set(words(query))];
  const docs = notes.flatMap((note) => {
    const title = words([note.name, note.type ?? '', ...note.keywords].join(' '));
    return note.sections
      .filter((section) => section.text)
      .map((section) => ({
        note,
        section,
        title: [...title, ...words(section.path.join(' '))],
        body: words(section.text),
      }));
  });
  if (!terms.length || !docs.length) return [];

  const average = docs.reduce((sum, doc) => sum + doc.body.length, 0) / docs.length || 1;
  const scores = new Array<number>(docs.length).fill(0);
  for (const term of terms) {
    const counts = docs.map(
      (doc) =>
        doc.body.reduce((sum, word) => sum + similarity(term, word), 0) +
        HEADING_WEIGHT * Math.max(0, ...doc.title.map((word) => similarity(term, word))),
    );
    const matching = counts.filter((count) => count > 0).length;
    const rarity = Math.log(1 + (docs.length - matching + 0.5) / (matching + 0.5));
    counts.forEach((count, i) => {
      const lengthFactor = 0.25 + 0.75 * (docs[i]!.body.length / average);
      scores[i]! += (rarity * count * 2.2) / (count + 1.2 * lengthFactor);
    });
  }

  const perNote = new Map<Note, number>();
  return docs
    .map((doc, i) => ({ doc, score: scores[i]! * (doc.note.type === 'source' ? SOURCE_WEIGHT : 1) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .filter(({ doc }) => {
      const seen = perNote.get(doc.note) ?? 0;
      perNote.set(doc.note, seen + 1);
      return seen < 2; // one long note must not crowd out the others
    })
    .slice(0, limit)
    .map(({ doc }) => ({ note: doc.note, section: doc.section, excerpt: excerptOf(doc.section.text, terms) }));
}
