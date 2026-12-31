import { linkName, normalise, type Note } from './vault.ts';

export type Problem = { path: string; text: string };

/** The lines without code, where a link or a "|" is only an example. */
function linesOf(body: string) {
  let fence: string | undefined;
  return body.split('\n').map((line) => {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark && (!fence || fence === mark)) {
      fence = fence ? undefined : mark;
      return '';
    }
    return fence ? '' : line.replace(/`[^`]*`/g, '');
  });
}

/** Punctuation and formatting often differ between a heading and a link to it. */
const loosely = (text: string) => normalise(text.replace(/[^\p{L}\p{N}]+/gu, ' '));
const isFile = (name: string) => /\.(?!md$)[a-z][a-z0-9]{1,4}$/i.test(name);
const isRow = (line: string | undefined) => line?.trimStart().startsWith('|') ?? false;
const isDivider = (line = '') => isRow(line) && line.includes('-') && /^[\s|:-]+$/.test(line);

/** What is wrong with the structure of the notes. It looks at all of them, so only the user may see the answer. */
export function findProblems(notes: Note[]): Problem[] {
  const named = Map.groupBy(notes, (note) => normalise(note.name));
  const linked = new Set<string>();
  const problems: Problem[] = [];

  for (const note of notes) {
    const found = new Set<string>();
    const lines = linesOf(note.body);
    const links = [...lines.join('\n').matchAll(/\[\[([^[\]\n]+)\]\]/g)].map((match) => match[1]!);
    for (const inside of [...links, ...note.metaLinks]) {
      const name = linkName(inside);
      const heading = inside.split('|')[0]!.replace(/\\$/, '').split('#').slice(1).at(-1)?.trim();
      const targets = name ? named.get(normalise(name)) : [note];
      if (!targets) {
        if (!isFile(name)) found.add(`Links to "${name}", which doesn't exist.`);
        continue;
      }
      if (!targets.includes(note)) linked.add(normalise(name));
      const headings = targets.flatMap((target) => [target.name, ...target.sections.flatMap(({ path }) => path)]);
      if (heading && !heading.startsWith('^') && !headings.some((known) => loosely(known) === loosely(heading)))
        found.add(`Links to the heading "${heading}" in "${targets[0]!.name}", which doesn't exist.`);
    }
    for (const [i, line] of lines.entries())
      if (isRow(line) && !isRow(lines[i - 1]) && !isDivider(lines[i + 1]))
        found.add(`Has a table row outside a table: ${line.trim().slice(0, 100)}`);
    if (named.get(normalise(note.name))!.length > 1)
      found.add('Another note has the same name, so links can lead to the wrong one.');
    // Files at the top level, such as a README, are often not knowledge notes.
    if (note.path.includes('/') && !note.type && !note.status)
      found.add("The details at the top of the note are missing or can't be read.");
    problems.push(...[...found].map((text) => ({ path: note.path, text })));
  }
  for (const { name, path } of notes)
    if (path.includes('/') && !linked.has(normalise(name))) problems.push({ path, text: 'No other note links to it.' });
  return problems;
}
