// Writes the made-up notes that a version without VAULT starts with: about as many and as long as in a real vault.
// Usage: node make-notes.ts, or node make-notes.ts <folder> for exactly the notes in a folder.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const folder = process.argv[2];
const from = folder ?? join(import.meta.dirname, '../test/fixtures/vault');
const notes: Record<string, string> = {};
for (const path of readdirSync(from, { recursive: true, encoding: 'utf8' })) {
  if (path.endsWith('.md')) notes[path] = readFileSync(join(from, path), 'utf8');
}
const words =
  'robot balcony tomato sensor pump garden battery winter plan notes travel museum harbour coffee bicycle weekend budget recipe forest signal'.split(
    ' ',
  );
let seed = 1;
const word = () => words[(seed = (seed * 48271) % 2147483647) % words.length]!;
const sentence = () => `${Array.from({ length: 14 }, word).join(' ')}.`;
for (let n = 1; !folder && n <= 50; n++) {
  const sections = Array.from(
    { length: 6 },
    (_, i) =>
      `## Part ${i + 1}\n\n- ${sentence()}\n- ${sentence()}\n- ${sentence()} See [[Career Overview]].\n- ${sentence()}\n`,
  );
  notes[`Filler/Filler ${n}.md`] =
    `---\ntype: project\nstatus: draft\nupdated: 2030-01-10\nsources:\n  - "[[Interview - Career - 2030-01]]"\ntags: [filler]\n---\n\n# Filler ${n}\n\n${sections.join('\n')}`;
}
writeFileSync(join(import.meta.dirname, 'src/notes.json'), JSON.stringify(notes));
console.log(`${Object.keys(notes).length} notes, ${Object.values(notes).join('').length} characters`);
