import { createHash } from 'node:crypto';
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { applyChanges, ChangeError, changesSchema, type Change, type FileChange } from './changes.ts';
import type { History } from './history.ts';
import { connections } from './connections.ts';
import { search } from './search.ts';
import { frontmatterLength, normalise, sectionNames, type Vault } from './vault.ts';

export type Row = { kind: 'same' | 'add' | 'remove' | 'gap'; text: string };
export type Preview = { version: string; warnings: string[]; notes: { name: string; path: string; rows: Row[]; metadata: Row[] }[] };
export type Waiting = { id: string; title: string; from: string; created: string; text: string; note?: string; changes: Change[]; preview?: Preview; problem?: string };

const CONTEXT = 3;

/** Line-by-line comparison, where unchanged lines far from a change are folded into one gap. */
export function compare(before: string, after: string): Row[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  let bottom = 0;
  while (bottom < a.length - top && bottom < b.length - top && a.at(-1 - bottom) === b.at(-1 - bottom)) bottom++;
  const x = a.slice(top, a.length - bottom);
  const y = b.slice(top, b.length - bottom);
  // longest[i][j]: how many lines x from i and y from j have in common
  const longest = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--) longest[i]![j] = x[i] === y[j] ? longest[i + 1]![j + 1]! + 1 : Math.max(longest[i + 1]![j]!, longest[i]![j + 1]!);

  const rows: Row[] = a.slice(0, top).map((text) => ({ kind: 'same', text }));
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) rows.push({ kind: 'same', text: x[i++]! }), j++;
    else if (i < x.length && (j >= y.length || longest[i + 1]![j]! >= longest[i]![j + 1]!)) rows.push({ kind: 'remove', text: x[i++]! });
    else rows.push({ kind: 'add', text: y[j++]! });
  }
  rows.push(...a.slice(a.length - bottom).map((text): Row => ({ kind: 'same', text })));

  const near = (index: number) => rows.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some((row) => row.kind !== 'same');
  return rows.flatMap((row, index) => (near(index) ? [row] : near(index + 1) || (index === rows.length - 1 && rows.length > 1) ? [{ kind: 'gap' as const, text: '' }] : []));
}

const parts = (content: string) => {
  const text = content.replaceAll('\r\n', '\n');
  const length = frontmatterLength(text);
  return { meta: text.slice(0, length), body: text.slice(length) };
};
const links = (text: string) => [...text.matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1]!.trim());
const changedOnly = (rows: Row[]) => rows.filter((row) => row.kind === 'add' || row.kind === 'remove');

const fingerprint = (content: string) => createHash('sha256').update(content).digest('hex');
const marked = ({ name, path, before, after }: FileChange) => ({
  name,
  path,
  rows: compare(parts(before).body.trim(), parts(after).body.trim()),
  metadata: changedOnly(compare(parts(before).meta, parts(after).meta)),
});

export class Review {
  private readonly vault: Vault;
  private readonly reader: Vault;
  private readonly folder: string;
  private readonly history: History;
  private queue: Promise<unknown> = Promise.resolve();

  /** `vault` holds the notes that approved suggestions may change, `reader` everything the user can read. */
  constructor(vault: Vault, reader: Vault, folder: string, history: History) {
    this.vault = vault;
    this.reader = reader;
    this.folder = folder;
    this.history = history;
  }

  /** One decision at a time, so two clicks can't mix their changes. */
  private inOrder<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.catch(() => {});
    return result;
  }

  private async files() {
    const entries = await readdir(this.folder, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && e.name.startsWith('Suggestion - ') && e.name.endsWith('.md')).map((e) => e.name).sort();
  }

  private async load(id: string): Promise<Omit<Waiting, 'preview' | 'problem'> & { problem?: string }> {
    // Only names that are really in the inbox, so an id can't point anywhere else.
    if (!(await this.files()).includes(id)) throw new ChangeError('This suggestion is no longer in the inbox.');
    const { meta, body } = parts(await readFile(join(this.folder, id), 'utf8'));
    let data: Record<string, unknown> = {};
    let problem: string | undefined;
    try {
      data = (parse(meta.replace(/^---$/gm, '')) as Record<string, unknown> | null) ?? {};
    } catch {
      problem = 'The details of this suggestion could not be read.';
    }
    const changes = data.changes === undefined ? undefined : changesSchema.safeParse(data.changes);
    if (changes && !changes.success) problem = 'The exact change in this suggestion is not valid. Write it yourself below.';
    return {
      id,
      title: /^# (.*)$/m.exec(body)?.[1] ?? id.replace(/\.md$/, ''),
      from: String(data.from ?? 'Unknown'),
      created: String(data.created ?? ''),
      text: body.split('\n').filter((line) => line.startsWith('>')).map((line) => line.replace(/^> ?/, '')).join('\n'),
      note: data.for === undefined ? undefined : String(data.for),
      changes: changes?.success ? changes.data : [],
      problem,
    };
  }

  private async work(id: string, changes: Change[]) {
    const { from, created } = await this.load(id);
    const date = new Date().toLocaleDateString('sv');
    const suggested = Number.isNaN(Date.parse(created)) ? date : new Date(created).toLocaleDateString('sv');
    const files = await applyChanges(this.vault, changesSchema.parse(changes), { source: `Suggestion from ${from}, ${suggested}, approved by the user`, date });
    return { from, files, preview: await this.describe(files) };
  }

  private async describe(files: FileChange[]): Promise<Preview> {
    const notes = await this.vault.notes();
    const known = new Set((await this.vault.allNames()).map(normalise));
    const warnings: string[] = [];
    for (const { name, before, after } of files) {
      const old = new Set(links(before));
      for (const link of new Set(links(after))) if (!old.has(link) && !known.has(normalise(link))) warnings.push(`Links to "${link}", which doesn't exist yet.`);
      const mentions = notes.filter((n) => !files.some((f) => f.path === n.path) && links(n.body).some((link) => normalise(link) === normalise(name))).map((n) => n.name);
      if (mentions.length) warnings.push(`Other notes link to ${name}, check if they need the same update: ${mentions.join(', ')}.`);
    }
    return {
      // Approving sends this back, so what gets saved is what was on the screen.
      version: fingerprint(JSON.stringify(files)),
      warnings,
      notes: files.map(marked),
    };
  }

  state() {
    return this.inOrder(() => this.readState());
  }

  private async readState() {
    const waiting = await Promise.all(
      (await this.files()).map(async (id): Promise<Waiting> => {
        const suggestion = await this.load(id);
        if (!suggestion.changes.length) return suggestion;
        try {
          return { ...suggestion, preview: (await this.work(id, suggestion.changes)).preview };
        } catch (error) {
          if (!(error instanceof ChangeError)) throw error;
          return { ...suggestion, problem: error.message };
        }
      }),
    );
    waiting.sort((a, b) => a.created.localeCompare(b.created));
    const all = await this.reader.notes();
    const names = new Map(all.map((n) => [normalise(n.name), n.name]));
    const notes = all.map((n) => ({
      name: n.name,
      path: n.path,
      status: n.status,
      updated: n.updated,
      editable: this.vault.isAllowed(n.path),
      sections: sectionNames(n),
      links: [...new Set([...links(n.body), ...[...n.related, ...n.sources].map((link) => link.split(/[|#]/)[0]!)].flatMap((link) => names.get(normalise(link.split('/').at(-1)!)) ?? []))],
    }));
    return { waiting, notes, connections: await connections(this.vault.root, all), history: await this.history.recent() };
  }

  /** One note as text, for reading in the dashboard. */
  async note(path: string) {
    const note = (await this.reader.notes()).find((n) => n.path === path);
    if (!note) throw new ChangeError('This note is no longer in the knowledge bank.');
    const content = await readFile(join(this.reader.root, path), 'utf8');
    return { path, text: parts(content).body.trim(), version: fingerprint(content) };
  }

  /** Saves the user's own edit. The metadata stays as it is, except for the date. */
  edit(path: string, text: string, version: string) {
    return this.inOrder(async () => {
      const note = (await this.reader.notes()).find((n) => n.path === path);
      if (!note) throw new ChangeError('This note is no longer in the knowledge bank.');
      const before = await readFile(join(this.reader.root, path), 'utf8');
      if (fingerprint(before) !== version) throw new ChangeError('This note was changed somewhere else while you were editing. Copy your text, cancel, and edit the new version.');
      const { meta, body } = parts(before);
      const wanted = text.replaceAll('\r\n', '\n').trim();
      if (!wanted) throw new ChangeError("A note can't be empty.");
      if (wanted === body.trim()) return;
      const [, start, end] = /^(\s*)[\s\S]*?(\s*)$/.exec(body)!;
      const after = meta.replace(/^updated:.*$/m, `updated: ${new Date().toLocaleDateString('sv')}`) + start + wanted + (end || '\n');
      await this.save([{ path, name: note.name, before, after: before.includes('\r\n') ? after.replaceAll('\n', '\r\n') : after }], () => this.history.saveEdit(note.name, path));
    });
  }

  /** Writes the files and records them in the history, or leaves everything as it was. */
  private async save(files: FileChange[], record: () => Promise<void>) {
    await this.history.saveOtherEdits();
    try {
      for (const { path, after } of files) {
        const target = join(this.vault.root, path);
        await writeFile(`${target}.tmp`, after);
        await rename(`${target}.tmp`, target); // never leaves a half-written note
      }
      await record();
    } catch (error) {
      await this.history.discard(files.map((file) => file.path));
      throw error;
    }
  }

  /** An earlier change, marked in its notes the same way as when it was approved. */
  async change(id: string) {
    const { item, files } = await this.history.changed(id);
    return { ...item, notes: files.map(marked) };
  }

  async search(query: string) {
    return search(await this.reader.notes(), query, 16).map(({ note, section, excerpt }) => ({ path: note.path, section: section.path.join(' > '), excerpt }));
  }

  async preview(id: string, changes: Change[]) {
    return (await this.work(id, changes)).preview;
  }

  approve(id: string, changes: Change[], version: string) {
    return this.inOrder(async () => {
      const { title } = await this.load(id);
      const { from, files, preview } = await this.work(id, changes);
      if (preview.version !== version) throw new ChangeError('The note has changed since you opened this. Check the change again.');
      await this.save(files, () => this.history.saveApproval(title, from, files.map((file) => file.path)));
      await rm(join(this.folder, id));
    });
  }

  reject(id: string) {
    return this.inOrder(async () => {
      await this.load(id);
      await rm(join(this.folder, id));
    });
  }

  undo(id: string) {
    return this.inOrder(() => this.history.undo(id));
  }
}
