import { notesWith, type Change, type FileChange } from './changes.ts';
import { codeOf } from './hash.ts';
import { similarity, words } from './search.ts';
import { linksIn, normalise, type Note, type Vault } from './vault.ts';

export type Related = { id: string; place: string; line: string };

/** How much a line has to share, where 1 is a word that no other line has. In a note that changes, one unusual word is enough. */
const MIN_SHARED = 1.1;
const MIN_SHARED_IN_NOTE = 0.7;
/** Words in more lines than this are everyday words, and say nothing about the topic. */
const isEveryday = (count: number, lines: number) => count > Math.max(8, lines * 0.02);
const MAX_MENTIONS = 8;
const MAX_IN_LINKED = 4;
/** Lines this close to a replaced one often depend on it, even without mentioning the same thing. */
const NEAR = 4;

export const lineCode = (path: string, line: string) => codeOf(`${path}\n${line}`);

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
export async function findRelated(
  vault: Vault,
  suggestion: { title: string; content: string; changes?: Change[] },
  files: FileChange[],
): Promise<Related[]> {
  const old = new Map(
    linesOf(await notesWith(vault, files, 'before')).map(({ note, line }) => [lineCode(note.path, line), note.path]),
  );
  // As the notes would be after the change, so lines that it already corrects don't come up.
  const after = await notesWith(vault, files, 'after');
  const lines = linesOf(after.filter((note) => note.type !== 'source')).map((entry) => ({
    ...entry,
    id: lineCode(entry.note.path, entry.line),
    words: words(entry.line),
  }));
  const isOld = (entry: { id: string }) => old.has(entry.id);

  const left = new Set(lines.map(({ id }) => id));
  const replaced = new Set(
    files.map((file) => file.path).filter((path) => [...old].some(([id, from]) => from === path && !left.has(id))),
  );
  const near = lines.filter(
    (entry, i) =>
      replaced.has(entry.note.path) &&
      isOld(entry) &&
      lines
        .slice(Math.max(0, i - NEAR), i + NEAR + 1)
        .some((other) => other.section === entry.section && !isOld(other)),
  );

  const said = [
    suggestion.title,
    suggestion.content,
    ...(suggestion.changes ?? []).flatMap((change) => [change.text, change.replaces ?? '']),
  ].join(' ');
  const share = (text: string) => {
    const scores = new Array<number>(lines.length).fill(0);
    for (const term of new Set(words(text).filter((word) => word.length > 2 && !/^\d+$/.test(word)))) {
      const found = lines.flatMap((entry, i) => (entry.words.some((word) => similarity(term, word) > 0) ? [i] : []));
      // Counted among the old lines, or the new text would make its own words look common.
      const count = found.filter((i) => isOld(lines[i]!)).length;
      if (isEveryday(count, lines.length)) continue;
      for (const i of found) scores[i]! += Math.log(lines.length / Math.max(1, count)) / Math.log(lines.length);
    }
    return scores;
  };
  const top = (scores: number[], max: number, least: (note: Note) => number) =>
    lines
      .map((entry, i) => ({ entry, score: scores[i]! }))
      .filter(({ entry, score }) => isOld(entry) && score >= least(entry.note))
      .sort((a, b) => b.score - a.score)
      .slice(0, max)
      .map(({ entry }) => entry);

  const changed = new Set(files.map((file) => file.path));
  const mentions = top(share(said), MAX_MENTIONS, (note) => (changed.has(note.path) ? MIN_SHARED_IN_NOTE : MIN_SHARED));
  // A linked note is often about the lines around the change, not only about the changed line.
  const linked = new Set(linksIn(said).map(normalise));
  const inLinked = top(share(near.map(({ line }) => line).join(' ')), MAX_IN_LINKED, (note) =>
    linked.has(normalise(note.name)) ? MIN_SHARED_IN_NOTE : Infinity,
  );

  return [...new Map([...near, ...mentions, ...inLinked].map((entry) => [entry.id, entry])).values()].map(
    ({ id, note, section, line }) => ({
      id,
      place: [note.name, ...section.path].join(' > '),
      line: line.length > 400 ? `${line.slice(0, 400)}…` : line,
    }),
  );
}
