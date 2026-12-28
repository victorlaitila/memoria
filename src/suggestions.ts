import { readdir, stat, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { stringify } from 'yaml';
import type { Change } from './changes.ts';

export type Suggestion = { title: string; content: string; note?: string; changes?: Change[] };

const PREFIX = 'Suggestion - ';
/** Stops a misbehaving chat from filling the inbox. */
const MAX_WAITING = 50;

const quote = (text: string) => text.split(/\r\n|\r|\n/).map((line) => `> ${line}`.trimEnd()).join('\n');
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Adds suggestions as new files in one folder. It cannot change, read back or delete anything. */
export class Inbox {
  private readonly folder: string;
  private readonly client: string;

  constructor(folder: string, client: string) {
    this.folder = folder;
    this.client = client;
  }

  async check(vaultRoot: string) {
    const path = relative(vaultRoot, this.folder);
    if (!path || path.startsWith('..')) throw new Error('--suggest must be a folder inside the vault.');
    const info = await stat(this.folder).catch(() => undefined);
    if (!info?.isDirectory()) throw new Error(`--suggest "${path}" is not a folder in the vault.`);
  }

  async add({ title, content, note, changes }: Suggestion): Promise<string> {
    const waiting = (await readdir(this.folder)).filter((name) => name.startsWith(PREFIX)).length;
    if (waiting >= MAX_WAITING) throw new Error(`${waiting} suggestions are already waiting. The user has to review them first.`);

    const now = new Date();
    const date = now.toLocaleDateString('sv'); // local date as YYYY-MM-DD
    const safeTitle = oneLine(title.normalize('NFC').replace(/[^\p{L}\p{N} -]+/gu, ' ')).slice(0, 80).trim() || 'Untitled';
    // The heading keeps its punctuation; only the file name has to do without.
    const shownTitle = oneLine(title.normalize('NFC').replace(/[^\p{L}\p{N} '’".,:&()/+-]+/gu, ' ')) || safeTitle;
    const meta = stringify({ type: 'suggestion', status: 'unverified', from: this.client, created: now.toISOString(), ...(note && { for: oneLine(note) }), ...(changes && { changes }) });
    // Quoted, so the text can't pass for metadata, headings or a reviewed note.
    const file = `---\n${meta}---\n\n# ${shownTitle}\n\nSuggested in a chat with ${this.client}. Not reviewed by the user.\n\n${quote(content.trim())}\n`;

    for (let n = 1; ; n++) {
      const name = `${PREFIX}${date} - ${safeTitle}${n > 1 ? ` ${n}` : ''}.md`;
      try {
        await writeFile(join(this.folder, name), file, { flag: 'wx' }); // wx never overwrites
        return shownTitle;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || n >= MAX_WAITING) throw error;
      }
    }
  }
}
