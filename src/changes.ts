import { stringify } from 'yaml';
import * as z from 'zod';
import { isInstructions, isNotePath } from './files.ts';
import {
  COVER,
  findNotes,
  findSection,
  frontmatterLength,
  HIDDEN,
  normalise,
  sectionNames,
  splitSections,
  type Note,
  type Vault,
} from './vault.ts';

export const changesSchema = z
  .array(
    z.object({
      action: z
        .enum(['add', 'replace', 'create'])
        .describe(
          'add puts text at the end of a section, or a new section at the end of a note. replace swaps existing text for new text. create makes a new note, only for a topic that has none.',
        ),
      note: z
        .string()
        .trim()
        .min(1)
        .max(300)
        .describe('Exact note name, as shown by search or overview. For create: a new, descriptive name.'),
      folder: z
        .string()
        .trim()
        .min(1)
        .max(300)
        .optional()
        .describe('For create: an existing folder, as shown by overview.'),
      section: z
        .string()
        .trim()
        .min(1)
        .max(300)
        .optional()
        .describe(
          'For add: the section heading, as shown by search after the note name. Leave it out for a new section, or if the note has no headings.',
        ),
      replaces: z
        .string()
        .min(1)
        .max(4000)
        .optional()
        .describe('For replace: the current text, copied exactly from read. It must appear once in the note.'),
      text: z
        .string()
        .trim()
        .min(1)
        .max(4000)
        .describe(
          'The new Markdown text, in the style of the note around it. No headings, except ## and ### for create, and for add when the text is a new section that starts with its ## heading.',
        ),
    }),
  )
  .min(1)
  .max(10);

export type Change = z.infer<typeof changesSchema>[number];
/** `before` is empty for a new note, and `after` for one that an undo removes again. */
export type FileChange = { path: string; name: string; before: string; after: string };

/** The notes as they are or will be. Both know the names of new notes, so that links to them look the same in both. */
export const notesWith = (vault: Vault, files: FileChange[], side: 'before' | 'after') =>
  vault.notes(new Map(files.map((file) => [file.path, file[side]])));

/** A problem that whoever wrote the change can fix, so the message says how. */
export class ChangeError extends Error {}

const isList = (line: string) => /^\s*(?:[-*+]|\d+[.)])\s/.test(line);
const isTable = (line: string) => line.trimStart().startsWith('|');
/** Only rows. A whole new table also has a line like "| --- | --- |". */
const areRows = (text: string) => text.split('\n').every((line) => isTable(line) && !/^[\s|:-]+$/.test(line));

/** Adds text at the end of a section, or of the whole note if it has no sections. */
function addToSection(content: string, noteName: string, section: string | undefined, text: string) {
  const offset = frontmatterLength(content);
  const lines = content.slice(offset).split('\n');
  const sections = splitSections(lines.join('\n'), noteName);
  const { start, end } = section ? sections[findSection(sections, section)]! : { start: -1, end: lines.length };
  let last = end - 1;
  while (last > start && !lines[last]!.trim()) last--;
  // Rows belong in the section's table, also when there is text after it.
  const table = areRows(text) ? lines.slice(0, last + 1).findLastIndex(isTable) : -1;
  if (table > start) last = table;

  const above = lines[last] ?? '';
  const first = text.split('\n')[0]!;
  // List items and table rows continue the block above. Anything else starts a new paragraph.
  const continues =
    last > start && ((isList(first) && (isList(above) || /^\s+\S/.test(above))) || (areRows(text) && isTable(above)));
  const below = lines.slice(last + 1);
  if (below[0]?.trim()) below.unshift('');
  return (
    content.slice(0, offset) + [...lines.slice(0, last + 1), ...(continues ? [] : ['']), text, ...below].join('\n')
  );
}

export const withDate = (meta: string, date: string) => meta.replace(/^updated:.*$/m, `updated: ${date}`);

/** Records when and from where a note changed, if the note keeps that metadata. */
function stamp(content: string, source: string, date: string) {
  const length = frontmatterLength(content);
  let meta = withDate(content.slice(0, length), date);
  const item = JSON.stringify(source);
  if (!meta.includes(item))
    meta = meta
      .replace(/^sources:[ \t]*\[(.*)\][ \t]*$/m, (_, items) => `sources: [${items.trim() ? `${items}, ` : ''}${item}]`)
      .replace(
        /^sources:[ \t]*\n(?:([ \t]*)(?=- )|)/m,
        (_, indent) => `sources:\n${indent ?? '  '}- ${item}\n${indent ?? ''}`,
      );
  return meta + content.slice(length);
}

const withoutCode = (text: string) => text.replace(/^(```|~~~)[\s\S]*?^\1/gm, '');
const folderOf = (path: string) => path.split('/').slice(0, -1).join('/');

/** A new note, with the metadata that the notes around it have. */
function newNote(
  vault: Vault,
  notes: Note[],
  { note, folder: wanted, text }: Change,
  origin: { source: string; date: string },
): FileChange {
  const name = note.normalize('NFC');
  const folders = [...new Set(notes.map((note) => folderOf(note.path)))].filter(
    (folder) => folder && vault.isAllowed(`${folder}/x.md`),
  );
  const folder = folders.find((known) => normalise(known) === normalise(wanted ?? '').replace(/\/+$/, ''));
  if (!folder)
    throw new ChangeError(`Say which folder the new note belongs in: ${folders.join('; ') || 'there is none'}`);
  const path = `${folder}/${name}.md`;
  if (/[\\/:*?"<>|#^[\]\n]|\.md$/i.test(name) || name.length > 100 || !isNotePath(path) || isInstructions(path))
    throw new ChangeError(`"${name}" can't be the name of a note. Use up to 100 letters, numbers, spaces and dashes.`);
  if (findNotes(notes, name).length)
    throw new ChangeError(`There already is a note called "${name}". Change that one instead.`);
  const body = text.replace(/^#\s+.*\n*/, '').trim(); // the name is the heading
  if (!body) throw new ChangeError('The new note has no text.');
  if (/^#\s/m.test(withoutCode(body)))
    throw new ChangeError('Use ## and ### for the headings of a new note. Its name is the main heading.');
  const types = new Set(notes.filter((note) => folderOf(note.path) === folder).map((note) => note.type));
  const [type] = types.size === 1 ? types : [];
  const meta = stringify({
    ...(type && { type }),
    status: 'confirmed',
    sources: [origin.source],
    created: origin.date,
    updated: origin.date,
  });
  return { path, name, before: '', after: `---\n${meta}---\n\n# ${name}\n\n${body}\n` };
}

/** Works out the exact new files without writing anything. Only notes the vault allows can be changed. */
export async function applyChanges(
  vault: Vault,
  changes: Change[],
  origin: { source: string; date: string },
): Promise<FileChange[]> {
  const notes = await vault.notes();
  const files = new Map<string, FileChange>();
  const created = new Map<string, FileChange>();
  for (const change of changes) {
    const { action, note: wanted, section, replaces, text } = change;
    if (text.includes(HIDDEN))
      throw new ChangeError(
        `The new text contains ${HIDDEN}. Links to hidden notes stay as they are, so replace only the part of the line before or after them.`,
      );
    if ((text.match(/^\s*(```|~~~)/gm)?.length ?? 0) % 2)
      throw new ChangeError('The new text has a code block that is not closed.');
    if (action === 'create') {
      const file = newNote(vault, notes, change, origin);
      if (created.has(normalise(file.name))) throw new ChangeError(`"${file.name}" is created twice.`);
      created.set(normalise(file.name), file);
      continue;
    }
    if (created.has(normalise(wanted)))
      throw new ChangeError(`"${wanted}" is a new note. Put all of its text in create.`);
    const found = findNotes(notes, wanted);
    if (!found.length) throw new ChangeError(`No note called "${wanted}" is available.`);
    if (found.length > 1)
      throw new ChangeError(`Several notes match "${wanted}". Use the path: ${found.map((n) => n.path).join(', ')}`);
    const note = found[0]!;
    const isNewSection = action === 'add' && !section && /^##\s/.test(text);
    if ((isNewSection ? /^(?:#|#{4,6})\s/m : /^#{1,6}\s/m).test(withoutCode(text)))
      throw new ChangeError(
        'The new text cannot contain headings, except when add makes a new section: then leave section out, start the text with ## and its name, and use only ## and ###.',
      );

    let file = files.get(note.path);
    if (!file) {
      const before = await vault.files.read(note.path);
      files.set(
        note.path,
        (file = { path: note.path, name: note.name, before, after: before.replaceAll('\r\n', '\n') }),
      );
    }
    if (action === 'add') {
      const names = sectionNames(note);
      if (isNewSection) {
        // Compared with what the tool can see, or the answer could confirm a guessed name of a hidden note.
        const headings = splitSections(text, note.name).flatMap(({ level, path }) =>
          level === 2 ? (path.at(-1) ?? []) : [],
        );
        if (headings.some((heading) => findSection(note.sections, heading) >= 0))
          throw new ChangeError(`"${note.name}" already has a section with that name. Add to that one.`);
      } else if (!section && names.length)
        throw new ChangeError(`Say which section of "${note.name}" to add to: ${names.join('; ')}`);
      if (section && findSection(note.sections, section) < 0) {
        throw new ChangeError(
          names.length
            ? `"${note.name}" has no section "${section}". Sections: ${names.join('; ')}. For a new one, leave section out and start the text with ## and its name.`
            : `"${note.name}" has no sections, so leave section out.`,
        );
      }
      file.after = addToSection(file.after, note.name, section, text);
    } else {
      if (!replaces?.trim()) throw new ChangeError('Say which text to replace, copied exactly from the note.');
      const body = file.after.slice(frontmatterLength(file.after));
      // Hidden links are covered, so a tool can't change them or find out what they say by trying.
      const covered = await vault.cover(body);
      const at = replaces.includes(COVER) ? -1 : covered.indexOf(replaces);
      if (at < 0)
        throw new ChangeError(
          `The text to replace is not in "${note.name}". Read the note again and copy it exactly. If the line has a ${HIDDEN}, replace only the part before or after it.`,
        );
      if (covered.includes(replaces, at + 1))
        throw new ChangeError(`The text to replace appears more than once in "${note.name}". Copy a longer part.`);
      file.after = file.after.slice(0, -body.length) + body.slice(0, at) + text + body.slice(at + replaces.length);
    }
  }
  const changed = [...files.values()].map((file) => {
    if (file.after === file.before) throw new ChangeError(`The change to "${file.name}" makes no difference.`);
    const after = stamp(file.after, origin.source, origin.date);
    return { ...file, after: file.before.includes('\r\n') ? after.replaceAll('\n', '\r\n') : after };
  });
  return [...created.values(), ...changed];
}
