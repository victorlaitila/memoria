import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FileChange } from './changes.ts';

const execute = promisify(execFile);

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
export class GitHistory {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  /** Works on every note, and leaves other files alone. */
  private gitForNotes(...args: string[]) {
    return this.git(...args, '--', '*.md');
  }

  private async git(...args: string[]) {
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
    });
    return stdout;
  }

  async check() {
    const top = await this.git('rev-parse', '--show-prefix').catch(() => undefined);
    if (top === undefined || top.trim())
      throw new Error('The vault has no version history of its own. Run "git init" in the vault folder first.');
  }

  /**
   * Saves every edited note, so what the sync replaces can be found again. Other files stay out, because the history
   * would keep a private attachment even after it is deleted.
   */
  async saveOtherEdits(message = 'Edits made outside Memoria') {
    if (!(await this.gitForNotes('status', '--porcelain', '--untracked-files=all'))) return;
    await this.gitForNotes('add', '--all');
    await this.gitForNotes('commit', '--quiet', '-m', message);
  }
}
