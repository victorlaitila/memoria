import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { ChangeError, type FileChange } from './changes.ts';

const run = promisify(execFile);
const APPROVED = 'Approved: ';
const EDITED = 'Edited: ';
const UNDID = 'Undoes: ';

/** `from` is empty for the user's own edits. */
export type HistoryItem = { id: string; title: string; date: string; from: string; paths: string[]; undone: boolean };

/** The vault's version history: a local git repository that never leaves the computer. */
export class History {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  private async git(...args: string[]) {
    // Fixed settings, so the user's own git hooks, signing and identity don't get involved.
    const settings = ['user.name=Memoria', 'user.email=memoria@localhost', 'commit.gpgsign=false', 'core.hooksPath=/dev/null', 'core.quotePath=false', 'core.autocrlf=false'];
    const { stdout } = await run('git', [...settings.flatMap((s) => ['-c', s]), ...args], { cwd: this.root, maxBuffer: 20_000_000 });
    return stdout;
  }

  async check() {
    const top = await this.git('rev-parse', '--show-prefix').catch(() => undefined);
    if (top === undefined || top.trim()) throw new Error('The vault has no version history of its own. Run "git init" in the vault folder first.');
  }

  /** Saves edits made elsewhere, such as in Obsidian, so an approval contains only what was approved. */
  async saveOtherEdits() {
    await this.git('add', '--all');
    if (await this.git('status', '--porcelain')) await this.git('commit', '--quiet', '-m', 'Edits made outside Memoria');
  }

  private async commit(paths: string[], ...message: string[]) {
    await this.git('add', '--', ...paths);
    await this.git('commit', '--quiet', ...message.flatMap((part) => ['-m', part]), '--', ...paths);
  }

  saveApproval(title: string, from: string, paths: string[]) {
    return this.commit(paths, APPROVED + title, `From: ${from}`);
  }

  saveEdit(name: string, path: string) {
    return this.commit([path], EDITED + name);
  }

  async discard(paths: string[]) {
    await this.git('checkout', '--quiet', 'HEAD', '--', ...paths);
  }

  async recent(): Promise<HistoryItem[]> {
    if (!(await this.git('rev-parse', '--verify', '--quiet', 'HEAD').catch(() => ''))) return [];
    // shortcut: an undo older than the last 100 approvals and undos is not recognised, page through the log when that matters
    const log = await this.git('log', '-100', '-E', `--grep=^(${APPROVED}|${EDITED}|${UNDID})`, '--name-only', '--format=%x1e%H%x1f%aI%x1f%s%x1f%b%x1f');
    const entries = log.split('\x1e').slice(1).map((entry) => entry.split('\x1f'));
    const undone = new Set(entries.flatMap(([, , , body]) => [...body!.matchAll(/^Undoes: ([0-9a-f]+)$/gm)].map((m) => m[1])));
    return entries
      .filter(([, , subject]) => subject!.startsWith(APPROVED) || subject!.startsWith(EDITED))
      .slice(0, 20)
      .map(([id, date, subject, body, files]) => ({
        id: id!,
        title: subject!.startsWith(EDITED) ? 'Your edit' : subject!.slice(APPROVED.length),
        date: date!,
        from: /^From: (.*)$/m.exec(body!)?.[1] ?? '',
        paths: files!.trim().split('\n'),
        undone: undone.has(id),
      }));
  }

  /** The notes before and after one listed change. */
  async changed(id: string): Promise<{ item: HistoryItem; files: FileChange[] }> {
    const item = (await this.recent()).find((entry) => entry.id === id); // only listed changes, so an id can't reach anything else
    if (!item) throw new ChangeError('This change is no longer in the list.');
    const files = item.paths.map(async (path) => ({
      name: basename(path, '.md'),
      path,
      before: await this.git('show', `${id}^:${path}`),
      after: await this.git('show', `${id}:${path}`),
    }));
    return { item, files: await Promise.all(files) };
  }

  async undo(id: string) {
    const item = (await this.recent()).find((entry) => entry.id === id && !entry.undone);
    if (!item) throw new ChangeError('That change can no longer be undone here.');
    await this.saveOtherEdits();
    try {
      await this.git('revert', '--no-commit', id);
    } catch {
      await this.git('revert', '--abort').catch(() => {});
      throw new ChangeError('This text has changed since then. Undo the newer change first, or edit the note yourself.');
    }
    await this.git('commit', '--quiet', '--allow-empty', '-m', `Undid: ${item.title}`, '-m', UNDID + id);
  }
}
