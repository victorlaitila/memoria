import { basename } from 'node:path';
import { ChangeError, type FileChange } from './changes.ts';
import { merge } from './diff.ts';
import { isNotePath, type Files } from './files.ts';
import type { Entry, History, HistoryItem } from './history.ts';
import { hash } from './hash.ts';
import { isSuggestion } from './suggestions.ts';
import type { Remote, RemoteChange } from './sync.ts';

/** The part of Cloudflare's SQLite storage that is used here. */
export type Sql = {
  exec(query: string, ...values: (string | number | null)[]): { toArray(): Record<string, unknown>[] };
};
type Transaction = <T>(work: () => T) => T;

const LISTED = "kind IN ('approved', 'edited')";

/** Notes and their history in a SQLite database, for the version online. */
export class SqlStore implements Files, History, Remote {
  private readonly sql: Sql;
  private readonly transaction: Transaction;

  constructor(sql: Sql, transaction: Transaction) {
    this.sql = sql;
    this.transaction = transaction;
    sql.exec('CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, content TEXT NOT NULL)');
    sql.exec(
      'CREATE TABLE IF NOT EXISTS changes (number INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL, date TEXT NOT NULL, undoes TEXT)',
    );
    sql.exec(
      'CREATE TABLE IF NOT EXISTS changed_files (change TEXT NOT NULL REFERENCES changes(id), path TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL, PRIMARY KEY (change, path))',
    );
  }

  private rows<T>(query: string, ...values: (string | number | null)[]) {
    return this.sql.exec(query, ...values).toArray() as T[];
  }

  private content(path: string) {
    return this.rows<{ content: string }>('SELECT content FROM files WHERE path = ?', path)[0]?.content;
  }

  async list() {
    return this.rows<{ path: string }>('SELECT path FROM files ORDER BY path').map((row) => row.path);
  }

  async read(path: string) {
    const content = this.content(path);
    if (content === undefined) throw new Error('There is no such note.');
    return content;
  }

  async create(path: string, content: string) {
    if (this.content(path) !== undefined) return false;
    this.sql.exec('INSERT INTO files (path, content) VALUES (?, ?)', path, content);
    return true;
  }

  async remove(path: string) {
    this.sql.exec('DELETE FROM files WHERE path = ?', path);
  }

  async hashes() {
    return Object.fromEntries(
      this.rows<{ path: string; content: string }>('SELECT path, content FROM files').map(({ path, content }) => [
        path,
        hash(content),
      ]),
    );
  }

  async contents(paths: string[]) {
    return Object.fromEntries(
      paths.flatMap((path) => {
        const content = this.content(path);
        return content === undefined ? [] : [[path, content]];
      }),
    );
  }

  /** Changes that come from the Mac. They are kept in the history, but not listed for undoing. */
  async apply(changes: RemoteChange[]) {
    this.transaction(() => {
      const id = this.log('synced', '', '', null);
      for (const { path, before, content } of changes) {
        if (!isNotePath(path)) throw new Error('Not a path for a note.');
        const now = this.content(path);
        if ((now === undefined ? null : hash(now)) !== before) throw new ChangeError('The note has changed.');
        if (content === null) this.sql.exec('DELETE FROM files WHERE path = ?', path);
        else this.sql.exec('INSERT OR REPLACE INTO files (path, content) VALUES (?, ?)', path, content);
        // Rejected suggestions must not stay in the history.
        if (!isSuggestion(path))
          this.sql.exec(
            'INSERT INTO changed_files (change, path, before, after) VALUES (?, ?, ?, ?)',
            id,
            path,
            now ?? '',
            content ?? '',
          );
      }
    });
  }

  private log(kind: string, title: string, from: string, undoes: string | null) {
    const id = crypto.randomUUID();
    this.sql.exec(
      'INSERT INTO changes (id, kind, title, source, date, undoes) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      kind,
      title,
      from,
      new Date().toISOString(),
      undoes,
    );
    return id;
  }

  private record(files: FileChange[], kind: string, title: string, from: string, undoes: string | null) {
    const id = this.log(kind, title, from, undoes);
    for (const { path, before, after } of files) {
      if ((this.content(path) ?? '') !== before)
        throw new ChangeError('The note has changed since you opened this. Check the change again.');
      if (after) this.sql.exec('INSERT OR REPLACE INTO files (path, content) VALUES (?, ?)', path, after);
      else this.sql.exec('DELETE FROM files WHERE path = ?', path);
      this.sql.exec(
        'INSERT INTO changed_files (change, path, before, after) VALUES (?, ?, ?, ?)',
        id,
        path,
        before,
        after,
      );
    }
  }

  async save(files: FileChange[], { kind, title, from }: Entry) {
    this.transaction(() => this.record(files, kind, title, from, null));
  }

  private item(id: string): HistoryItem | undefined {
    return this.items().find((item) => item.id === id); // only listed changes
  }

  private items(): HistoryItem[] {
    return this.rows<{ id: string; kind: string; title: string; source: string; date: string; undone: number }>(
      `SELECT id, kind, title, source, date, EXISTS (SELECT 1 FROM changes u WHERE u.undoes = c.id) AS undone FROM changes c WHERE ${LISTED} ORDER BY number DESC LIMIT 20`,
    ).map(({ id, kind, title, source, date, undone }) => ({
      id,
      title: kind === 'edited' ? 'Your edit' : title,
      date,
      from: source,
      paths: this.files(id).map((file) => file.path),
      undone: Boolean(undone),
    }));
  }

  private files(id: string): FileChange[] {
    return this.rows<Omit<FileChange, 'name'>>(
      'SELECT path, before, after FROM changed_files WHERE change = ? ORDER BY path',
      id,
    ).map((file) => ({ ...file, name: basename(file.path, '.md') }));
  }

  async recent() {
    return this.items();
  }

  async changed(id: string) {
    const item = this.item(id);
    if (!item) throw new ChangeError('This change is no longer in the list.');
    return { item, files: this.files(id) };
  }

  async undo(id: string) {
    const item = this.item(id);
    if (!item || item.undone) throw new ChangeError('That change can no longer be undone here.');
    this.transaction(() => {
      const files = this.files(id).map((file) => {
        const now = this.content(file.path);
        // A new note is removed again, unless something was written in it since.
        const after =
          now === undefined
            ? undefined
            : file.before
              ? merge(file.after, now, file.before)
              : now === file.after
                ? ''
                : undefined;
        if (now === undefined || after === undefined)
          throw new ChangeError(
            'This text has changed since then. Undo the newer change first, or edit the note yourself.',
          );
        return { ...file, before: now, after };
      });
      this.record(files, 'undone', item.title, '', id);
    });
  }
}
