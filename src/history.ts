import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { ChangeError, type FileChange } from './changes.ts';
import { DiskFiles } from './files.ts';

const execute = promisify(execFile);
const APPROVED = 'Approved: ';
const EDITED = 'Edited: ';
const UNDID = 'Undoes: ';

/** `from` is empty for the user's own edits. */
export type HistoryItem = { id: string; title: string; date: string; from: string; paths: string[]; undone: boolean };

/** What is being saved. `from` is the tool that suggested it, and empty for the user's own edits. */
export type Entry = { kind: 'approved' | 'edited'; title: string; from: string };

export interface History {
  /** Writes the notes and records the change, or leaves everything as it was. */
  save(files: FileChange[], entry: Entry): Promise<void>;
  /** The latest changes that can be shown and undone. */
  recent(): Promise<HistoryItem[]>;
  /** The notes before and after one listed change. */
  changed(id: string): Promise<{ item: HistoryItem; files: FileChange[] }>;
  undo(id: string): Promise<void>;
}

/** The history on the Mac: a local git repository that never leaves the computer. */
export class GitHistory implements History {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  private git(...args: string[]) {
    return this.run(args, { GIT_LITERAL_PATHSPECS: '1' }); // a note called "*" means only that note
  }

  /** Works on every note, and leaves other files alone. */
  private gitForNotes(...args: string[]) {
    return this.run([...args, '--', '*.md'], {});
  }

  private async run(args: string[], env: Record<string, string>) {
    // Fixed settings, so the user's own git hooks, signing and identity don't get involved.
    const settings = [
      'user.name=Memoria',
      'user.email=memoria@localhost',
      'commit.gpgsign=false',
      'core.hooksPath=/dev/null',
      'core.quotePath=false',
      'core.autocrlf=false',
    ];
    const { stdout } = await execute('git', [...settings.flatMap((s) => ['-c', s]), ...args], {
      cwd: this.root,
      maxBuffer: 20_000_000,
      env: { ...process.env, ...env },
    });
    return stdout;
  }

  async check() {
    const top = await this.git('rev-parse', '--show-prefix').catch(() => undefined);
    if (top === undefined || top.trim())
      throw new Error('The vault has no version history of its own. Run "git init" in the vault folder first.');
  }

  /**
   * Saves notes edited elsewhere, such as in Obsidian, so an approval contains only what was approved. Other files stay
   * out, because the history would keep a private attachment even after it is deleted.
   */
  async saveOtherEdits(message = 'Edits made outside Memoria') {
    if (!(await this.gitForNotes('status', '--porcelain', '--untracked-files=all'))) return;
    await this.gitForNotes('add', '--all');
    await this.gitForNotes('commit', '--quiet', '-m', message);
  }

  async save(files: FileChange[], { kind, title, from }: Entry) {
    await this.saveOtherEdits();
    const paths = files.map((file) => file.path);
    const disk = new DiskFiles(this.root);
    const known = await disk.list(); // an existing note can also be empty
    const created: string[] = [];
    try {
      for (const { path, before, after } of files) {
        if (before || kind === 'edited') await disk.write(path, after);
        else if (await disk.create(path, after)) created.push(path);
        else throw new ChangeError(`There already is a note at ${path}.`);
      }
      await this.git('add', '--', ...paths);
      const message = kind === 'edited' ? ['-m', EDITED + title] : ['-m', APPROVED + title, '-m', `From: ${from}`];
      await this.git('commit', '--quiet', ...message, '--', ...paths);
    } catch (error) {
      await this.git('reset', '--quiet', '--', ...paths);
      for (const path of created) await disk.remove(path);
      const existing = paths.filter((path) => !created.includes(path) && known.includes(path));
      if (existing.length) await this.git('checkout', '--quiet', 'HEAD', '--', ...existing);
      throw error;
    }
  }

  async recent(): Promise<HistoryItem[]> {
    if (!(await this.git('rev-parse', '--verify', '--quiet', 'HEAD').catch(() => ''))) return [];
    // shortcut: an undo older than the last 100 approvals and undos is not recognised, page through the log when that matters
    const log = await this.git(
      'log',
      '-100',
      '-E',
      `--grep=^(${APPROVED}|${EDITED}|${UNDID})`,
      '--name-only',
      '-z', // or git puts quotes around unusual names
      '--format=%x1e%H%x1f%aI%x1f%s%x1f%b%x1f',
    );
    const entries = log
      .split('\x1e')
      .slice(1)
      .map((entry) => entry.split('\x1f'));
    const undone = new Set(
      entries.flatMap(([, , , body]) => [...body!.matchAll(/^Undoes: ([0-9a-f]+)$/gm)].map((m) => m[1])),
    );
    return entries
      .filter(([, , subject]) => subject!.startsWith(APPROVED) || subject!.startsWith(EDITED))
      .slice(0, 20)
      .map(([id, date, subject, body, files]) => ({
        id: id!,
        title: subject!.startsWith(EDITED) ? 'Your edit' : subject!.slice(APPROVED.length),
        date: date!,
        from: /^From: (.*)$/m.exec(body!)?.[1] ?? '',
        paths: files!.replace(/^\0\n/, '').split('\0').filter(Boolean),
        undone: undone.has(id),
      }));
  }

  async changed(id: string): Promise<{ item: HistoryItem; files: FileChange[] }> {
    const item = (await this.recent()).find((entry) => entry.id === id); // only listed changes, so an id can't reach anything else
    if (!item) throw new ChangeError('This change is no longer in the list.');
    const files = item.paths.map(async (path) => ({
      name: basename(path, '.md'),
      path,
      before: await this.git('show', `${id}^:${path}`).catch(() => ''), // a new note
      after: await this.git('show', `${id}:${path}`),
    }));
    return { item, files: await Promise.all(files) };
  }

  async undo(id: string) {
    const item = (await this.recent()).find((entry) => entry.id === id && !entry.undone);
    if (!item) throw new ChangeError('That change can no longer be undone here.');
    await this.saveOtherEdits();
    await this.git('reset', '--quiet'); // other files that the user has staged must not be part of the undo
    try {
      await this.git('revert', '--no-commit', id);
    } catch {
      await this.git('revert', '--abort').catch(() => {});
      throw new ChangeError(
        'This text has changed since then. Undo the newer change first, or edit the note yourself.',
      );
    }
    await this.git('commit', '--quiet', '--allow-empty', '-m', `Undid: ${item.title}`, '-m', UNDID + id);
  }
}
