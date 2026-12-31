import { stringify } from 'yaml';
import type { Change } from './changes.ts';
import { localDate } from './dates.ts';
import type { Files } from './files.ts';

/** `checked` has the related lines that the AI tool says are still right, `unchecked` those it didn't answer for, `review` what a second AI found, or "failed" if it couldn't check. */
export type Suggestion = {
  title: string;
  content: string;
  note?: string;
  changes?: Change[];
  checked?: { place: string; line: string }[];
  unchecked?: { place: string; line: string }[];
  review?: string[] | 'failed';
};

const PREFIX = 'Suggestion - ';

export const isSuggestion = (path: string) => path.split('/').at(-1)!.startsWith(PREFIX);

/** The paths of the suggestions waiting in an inbox folder. */
export const waitingIn = async (files: Files, folder: string) =>
  (await files.list()).filter(
    (path) => path.startsWith(`${folder}/${PREFIX}`) && !path.slice(folder.length + 1).includes('/'),
  );

/** Stops a misbehaving chat from filling the inbox. */
const MAX_WAITING = 50;

const quote = (text: string) =>
  text
    .split(/\r\n|\r|\n/)
    .map((line) => `> ${line}`.trimEnd())
    .join('\n');
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Adds suggestions as new files in one folder. It cannot change, read back or delete anything. */
export class Inbox {
  private readonly files: Files;
  private readonly folder: string;
  private readonly client: string;

  constructor(files: Files, folder: string, client: string) {
    this.files = files;
    this.folder = folder;
    this.client = client;
  }

  async add({ title, content, note, changes, checked, unchecked, review }: Suggestion): Promise<string> {
    const waiting = (await waitingIn(this.files, this.folder)).length;
    if (waiting >= MAX_WAITING)
      throw new Error(`${waiting} suggestions are already waiting. The user has to review them first.`);

    const now = new Date();
    const date = localDate(now);
    const safeTitle =
      oneLine(title.normalize('NFC').replace(/[^\p{L}\p{N} -]+/gu, ' '))
        .slice(0, 80)
        .trim() || 'Untitled';
    // The heading keeps its punctuation; only the file name has to do without.
    const shownTitle = oneLine(title.normalize('NFC').replace(/[^\p{L}\p{N} '’".,:&()/+-]+/gu, ' ')) || safeTitle;
    const meta = stringify({
      type: 'suggestion',
      status: 'unverified',
      from: this.client,
      created: now.toISOString(),
      ...(note && { for: oneLine(note) }),
      ...(changes && { changes }),
      ...(checked && { checked }),
      ...(unchecked?.length && { unchecked }),
      ...(review && { review }),
    });
    // Quoted, so the text can't pass for metadata, headings or a reviewed note.
    const file = `---\n${meta}---\n\n# ${shownTitle}\n\nSuggested in a chat with ${this.client}. Not reviewed by the user.\n\n${quote(content.trim())}\n`;

    for (let n = 1; ; n++) {
      const name = `${PREFIX}${date} - ${safeTitle}${n > 1 ? ` ${n}` : ''}.md`;
      if (await this.files.create(`${this.folder}/${name}`, file)) return shownTitle;
      if (n >= MAX_WAITING) throw new Error('Too many suggestions have this title. Choose another one.');
    }
  }
}
