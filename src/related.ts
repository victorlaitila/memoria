import { createHash } from 'node:crypto';
import type { Change, FileChange } from './changes.ts';
import { similarity, words } from './search.ts';
import type { Note, Vault } from './vault.ts';

export type Related = { id: string; place: string; line: string };

/** A line has to share more than this many of the rarest possible words. One word alone is never enough. */
const MIN_SHARED = 1.1;
const MAX_MENTIONS = 8;
/** Lines this close to a replaced one often depend on it, even without mentioning the same thing. */
const NEAR = 4;

const idOf = (path: string, line: string) => createHash('sha256').update(`${path}\n${line}`).digest('hex').slice(0, 6);

function linesOf(notes: Note[]) {
  return notes.flatMap((note) =>
    note.sections.flatMap((section) =>
      section.text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => /[\p{L}\p{N}]/u.test(line))
        .map((line) => ({ note, section, line })),
    ),
  );
}

/**
 * Lines that could be wrong after a change, because they mention the same things or are next to a replaced line.
 * This only finds candidates. Whether they are still right is for the AI tool that knows the conversation to judge.
 */
export async function findRelated(vault: Vault, suggestion: { title: string; content: string; changes?: Change[] }, files: FileChange[]): Promise<Related[]> {
  const old = new Map(linesOf(await vault.notes()).map(({ note, line }) => [idOf(note.path, line), note.path]));
  // As the notes would be after the change, so lines that it already corrects don't come up.
  const after = await vault.notes(new Map(files.map((file) => [file.path, file.after])));
  const lines = linesOf(after.filter((note) => note.type !== 'source')).map((entry) => ({ ...entry, id: idOf(entry.note.path, entry.line), words: words(entry.line) }));
  const isOld = (entry: { id: string }) => old.has(entry.id);

  const said = [suggestion.title, suggestion.content, ...(suggestion.changes ?? []).flatMap((change) => [change.text, change.replaces ?? ''])].join(' ');
  const scores = new Array<number>(lines.length).fill(0);
  for (const term of new Set(words(said).filter((word) => word.length > 2 && !/^\d+$/.test(word)))) {
    const found = lines.flatMap((entry, i) => (entry.words.some((word) => similarity(term, word) > 0) ? [i] : []));
    // Counted among the old lines, or the new text would make its own words look common.
    const weight = Math.log(lines.length / Math.max(1, found.filter((i) => isOld(lines[i]!)).length));
    for (const i of found) scores[i]! += weight;
  }
  const mentions = lines
    .map((entry, i) => ({ entry, score: scores[i]! }))
    .filter(({ entry, score }) => score >= MIN_SHARED * Math.log(lines.length) && isOld(entry))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MENTIONS)
    .map(({ entry }) => entry);

  const left = new Set(lines.map(({ id }) => id));
  const replaced = new Set(files.map((file) => file.path).filter((path) => [...old].some(([id, from]) => from === path && !left.has(id))));
  const near = lines.filter((entry, i) => replaced.has(entry.note.path) && isOld(entry)
    && lines.slice(Math.max(0, i - NEAR), i + NEAR + 1).some((other) => other.section === entry.section && !isOld(other)));

  return [...new Map([...near, ...mentions].map((entry) => [entry.id, entry])).values()].map(({ id, note, section, line }) => ({
    id,
    place: [note.name, ...section.path].join(' > '),
    line: line.length > 400 ? `${line.slice(0, 400)}…` : line,
  }));
}
