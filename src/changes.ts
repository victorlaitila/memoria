import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { findNotes, findSection, frontmatterLength, HIDDEN, sectionNames, splitSections, type Vault } from './vault.ts';

export const changesSchema = z
  .array(
    z.object({
      action: z.enum(['add', 'replace']).describe('add puts text at the end of a section. replace swaps existing text for new text.'),
      note: z.string().trim().min(1).max(300).describe('Exact note name, as shown by search or overview.'),
      section: z.string().trim().min(1).max(300).optional().describe('For add: the section heading, as shown by search after the note name.'),
      replaces: z.string().min(1).max(4000).optional().describe('For replace: the current text, copied exactly from read. It must appear once in the note.'),
      text: z.string().trim().min(1).max(4000).describe('The new Markdown text, in the style of the note around it. No headings.'),
    }),
  )
  .min(1)
  .max(5);

export type Change = z.infer<typeof changesSchema>[number];
export type FileChange = { path: string; name: string; before: string; after: string };

/** A problem that whoever wrote the change can fix, so the message says how. */
export class ChangeError extends Error {}

const isList = (line: string) => /^\s*(?:[-*+]|\d+[.)])\s/.test(line);
const isTable = (line: string) => line.trimStart().startsWith('|');

function addToSection(content: string, noteName: string, section: string, text: string) {
  const offset = frontmatterLength(content);
  const lines = content.slice(offset).split('\n');
  const sections = splitSections(lines.join('\n'), noteName);
  const { start, end } = sections[findSection(sections, section)]!;
  let last = end - 1;
  while (last > start && !lines[last]!.trim()) last--;

  const above = lines[last]!;
  const first = text.split('\n')[0]!;
  // List items and table rows continue the block above. Anything else starts a new paragraph.
  const continues = last > start && ((isList(first) && (isList(above) || /^\s+\S/.test(above))) || (isTable(first) && isTable(above)));
  const below = lines.slice(last + 1);
  if (below[0]?.trim()) below.unshift('');
  return content.slice(0, offset) + [...lines.slice(0, last + 1), ...(continues ? [] : ['']), text, ...below].join('\n');
}

/** Records when and from where a note changed, if the note keeps that metadata. */
function stamp(content: string, source: string, date: string) {
  const length = frontmatterLength(content);
  let meta = content.slice(0, length).replace(/^updated: .*$/m, `updated: ${date}`);
  const line = `  - ${JSON.stringify(source)}\n`;
  if (!meta.includes(line)) meta = meta.replace(/^sources:[ \t]*\n(?=\s+- )/m, (match) => match + line);
  return meta + content.slice(length);
}

/** Works out the exact new files without writing anything. Only notes the vault allows can be changed. */
export async function applyChanges(vault: Vault, changes: Change[], origin: { source: string; date: string }): Promise<FileChange[]> {
  const notes = await vault.notes();
  const files = new Map<string, FileChange>();
  for (const { action, note: wanted, section, replaces, text } of changes) {
    const found = findNotes(notes, wanted);
    if (!found.length) throw new ChangeError(`No note called "${wanted}" is available.`);
    if (found.length > 1) throw new ChangeError(`Several notes match "${wanted}". Use the path: ${found.map((n) => n.path).join(', ')}`);
    const note = found[0]!;
    if (text.includes(HIDDEN)) throw new ChangeError(`The new text contains ${HIDDEN}. Leave that part out.`);
    if (/^#{1,6}\s/m.test(text.replace(/^(```|~~~)[\s\S]*?^\1/gm, ''))) throw new ChangeError('The new text cannot contain headings.');
    if ((text.match(/^\s*(```|~~~)/gm)?.length ?? 0) % 2) throw new ChangeError('The new text has a code block that is not closed.');

    let file = files.get(note.path);
    if (!file) {
      const before = await readFile(join(vault.root, note.path), 'utf8');
      files.set(note.path, (file = { path: note.path, name: note.name, before, after: before.replaceAll('\r\n', '\n') }));
    }
    if (action === 'add') {
      if (!section) throw new ChangeError(`Say which section of "${note.name}" to add to: ${sectionNames(note).join('; ') || 'it has none'}`);
      if (findSection(note.sections, section) < 0) {
        throw new ChangeError(`"${note.name}" has no section "${section}". Sections: ${sectionNames(note).join('; ') || 'none'}`);
      }
      file.after = addToSection(file.after, note.name, section, text);
    } else {
      if (!replaces?.trim()) throw new ChangeError('Say which text to replace, copied exactly from the note.');
      const body = file.after.slice(frontmatterLength(file.after));
      const count = body.split(replaces).length - 1;
      // The visible text is checked too, so a guess can't confirm the name of a hidden note.
      if (!count || !note.body.includes(replaces)) throw new ChangeError(`The text to replace is not in "${note.name}". Read the note again and copy it exactly, without any ${HIDDEN}.`);
      if (count > 1) throw new ChangeError(`The text to replace appears ${count} times in "${note.name}". Copy a longer part.`);
      file.after = file.after.slice(0, -body.length) + body.replace(replaces, () => text);
    }
  }
  return [...files.values()].map((file) => {
    if (file.after === file.before) throw new ChangeError(`The change to "${file.name}" makes no difference.`);
    const after = stamp(file.after, origin.source, origin.date);
    return { ...file, after: file.before.includes('\r\n') ? after.replaceAll('\n', '\r\n') : after };
  });
}
