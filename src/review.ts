import { parse } from 'yaml';
import * as z from 'zod';
import { applyChanges, ChangeError, changesSchema, withDate, type Change, type FileChange } from './changes.ts';
import { addedIn, findBroken, findLost, findMoney, findOldDates, findOpen, findSecrets } from './checks.ts';
import type { Connection } from './connections.ts';
import { localDate } from './dates.ts';
import { compare, type Row } from './diff.ts';
import { hash } from './hash.ts';
import type { History } from './history.ts';
import { search } from './search.ts';
import type { Keep, Sync } from './sync.ts';
import { waitingIn } from './suggestions.ts';
import { findProblems } from './health.ts';
import { frontmatterLength, linkName, linksIn, normalise, sectionNames, type Note, type Vault } from './vault.ts';

export type Preview = {
  version: string;
  warnings: string[];
  notes: { name: string; path: string; isNew: boolean; rows: Row[]; metadata: Row[] }[];
};
export type Waiting = {
  id: string;
  title: string;
  from: string;
  created: string;
  text: string;
  note?: string;
  changes: Change[];
  checked?: { place: string; line: string }[];
  unchecked?: { place: string; line: string }[];
  review?: string[] | 'failed';
  preview?: Preview;
  problem?: string;
};

const checkedSchema = z.array(z.object({ place: z.string(), line: z.string() }));
const reviewSchema = z.union([z.literal('failed'), z.array(z.string())]);

const parts = (content: string) => {
  const text = content.replaceAll('\r\n', '\n');
  const length = frontmatterLength(text);
  return { meta: text.slice(0, length), body: text.slice(length) };
};
const changedOnly = (rows: Row[]) =>
  rows.filter((row) => (row.kind === 'add' || row.kind === 'remove') && row.text && row.text !== '---');

const marked = ({ name, path, before, after }: FileChange) => ({
  name,
  path,
  isNew: !before,
  rows: compare(parts(before).body.trim(), parts(after).body.trim()),
  metadata: changedOnly(compare(parts(before).meta, parts(after).meta)),
});

export class Review {
  private readonly vault: Vault;
  private readonly reader: Vault;
  private readonly folder: string;
  private readonly history: History;
  private readonly connections: (notes: Note[]) => Promise<Connection[]>;
  private readonly sync?: Sync;
  private queue: Promise<unknown> = Promise.resolve();

  /** `vault` holds the notes that approved suggestions may change, `reader` everything the user can read. */
  constructor(
    vault: Vault,
    reader: Vault,
    folder: string,
    history: History,
    connections: (notes: Note[]) => Promise<Connection[]>,
    sync?: Sync,
  ) {
    this.sync = sync;
    this.vault = vault;
    this.reader = reader;
    this.folder = folder;
    this.history = history;
    this.connections = connections;
  }

  /** One decision at a time, so two clicks can't mix their changes. */
  inOrder<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.catch(() => {});
    return result;
  }

  private async files() {
    return (await waitingIn(this.vault.files, this.folder)).map((path) => path.slice(this.folder.length + 1));
  }

  private async load(id: string): Promise<Omit<Waiting, 'preview' | 'problem'> & { problem?: string }> {
    // Only names that are really in the inbox, so an id can't point anywhere else.
    if (!(await this.files()).includes(id)) throw new ChangeError('This suggestion is no longer in the inbox.');
    const { meta, body } = parts(await this.vault.files.read(`${this.folder}/${id}`));
    let data: Record<string, unknown> = {};
    let problem: string | undefined;
    try {
      data = (parse(meta.replace(/^---$/gm, '')) as Record<string, unknown> | null) ?? {};
    } catch {
      problem = 'The details of this suggestion could not be read.';
    }
    const changes = data.changes === undefined ? undefined : changesSchema.safeParse(data.changes);
    if (changes && !changes.success)
      problem = 'The exact change in this suggestion is not valid. Write it yourself below.';
    return {
      id,
      title: /^# (.*)$/m.exec(body)?.[1] ?? id.replace(/\.md$/, ''),
      from: String(data.from ?? 'Unknown'),
      created: String(data.created ?? ''),
      text: body
        .split('\n')
        .filter((line) => line.startsWith('>'))
        .map((line) => line.replace(/^> ?/, ''))
        .join('\n'),
      note: data.for === undefined ? undefined : String(data.for),
      changes: changes?.success ? changes.data : [],
      checked: checkedSchema.optional().catch(undefined).parse(data.checked),
      unchecked: checkedSchema.optional().catch(undefined).parse(data.unchecked),
      review: reviewSchema.optional().catch(undefined).parse(data.review),
      problem,
    };
  }

  private async work(id: string, changes: Change[]) {
    const { from, created, checked } = await this.load(id);
    const date = localDate();
    const suggested = Number.isNaN(Date.parse(created)) ? date : localDate(new Date(created));
    const files = await applyChanges(this.vault, changesSchema.parse(changes), {
      source: `Suggestion from ${from}, ${suggested}, approved by the user`,
      date,
    });
    return { from, files, preview: await this.describe(files, Boolean(checked)) };
  }

  /** `isChecked` means that the AI tool already went through the related lines. */
  private async describe(files: FileChange[], isChecked: boolean): Promise<Preview> {
    const notes = await this.vault.notes();
    const added = addedIn(files);
    const names = await this.vault.allNames();
    const taken = new Set(names.map(normalise));
    const warnings = [
      ...findSecrets(added).map((kind) => `This looks like ${kind}. Don't approve it unless that is wrong.`),
      // The AI tool wasn't told, because the other note can be one that it may not see.
      ...files
        .filter(({ before, name }) => !before && taken.has(normalise(name)))
        .map(({ name }) => `Another note is already called "${name}". Links could lead to the wrong one.`),
      ...[
        ...findMoney(added),
        ...files.flatMap(({ before, after }) =>
          findBroken(after, before, [...names, ...files.map((file) => file.name)]),
        ),
        ...findLost(files),
        ...findOldDates(files, localDate()),
        ...findOpen(files),
      ].map(({ text }) => text),
    ];
    for (const { name } of files) {
      const mentions = notes
        .filter(
          (n) =>
            !files.some((f) => f.path === n.path) &&
            linksIn(n.body).some((link) => normalise(link) === normalise(name)),
        )
        .map((n) => n.name);
      if (mentions.length && !isChecked)
        warnings.push(`Other notes link to ${name}, check if they need the same update: ${mentions.join(', ')}.`);
    }
    return {
      // Approving sends this back, so what gets saved is what was on the screen.
      version: hash(JSON.stringify(files)),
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
      links: [
        ...new Set(
          [...linksIn(n.body), ...[...n.related, ...n.sources].map(linkName)].flatMap(
            (link) => names.get(normalise(link)) ?? [],
          ),
        ),
      ],
    }));
    return {
      waiting,
      notes,
      connections: await this.connections(all),
      history: await this.history.recent(),
      problems: findProblems(all),
      sync: this.syncState(),
    };
  }

  private syncState() {
    if (!this.sync) return undefined;
    const { clashes, ...status } = this.sync.status();
    // Marked as changes from the online version to the one on the Mac.
    const shown = clashes.map(({ path, mac, online, version }) => ({
      ...marked({ path, name: path.split('/').at(-1)!.replace(/\.md$/, ''), before: online ?? '', after: mac ?? '' }),
      version,
      deleted: mac === undefined ? 'mac' : online === undefined ? 'online' : undefined,
    }));
    return { ...status, clashes: shown };
  }

  /** The user's choice for notes that changed both on the Mac and online. */
  async resolve(chosen: { path: string; version: string }[], keep: Keep) {
    if (!this.sync) throw new ChangeError('This version has no sync.');
    await this.sync.resolve(chosen, keep);
    await this.sync.run((work) => this.inOrder(work));
  }

  /** One note as text, for reading in the dashboard. */
  async note(path: string) {
    const note = (await this.reader.notes()).find((n) => n.path === path);
    if (!note) throw new ChangeError('This note is no longer in the knowledge bank.');
    const content = await this.reader.files.read(path);
    return { path, text: parts(content).body.trim(), version: hash(content) };
  }

  /** Saves the user's own edit. The metadata stays as it is, except for the date. */
  edit(path: string, text: string, version: string) {
    return this.inOrder(async () => {
      const note = (await this.reader.notes()).find((n) => n.path === path);
      if (!note) throw new ChangeError('This note is no longer in the knowledge bank.');
      const before = await this.reader.files.read(path);
      if (hash(before) !== version)
        throw new ChangeError(
          'This note was changed somewhere else while you were editing. Copy your text, cancel, and edit the new version.',
        );
      const { meta, body } = parts(before);
      const wanted = text.replaceAll('\r\n', '\n').trim();
      if (!wanted) throw new ChangeError("A note can't be empty.");
      if (wanted === body.trim()) return;
      const [, start, end] = /^(\s*)[\s\S]*?(\s*)$/.exec(body)!;
      const after = withDate(meta, localDate()) + start + wanted + (end || '\n');
      await this.history.save(
        [{ path, name: note.name, before, after: before.includes('\r\n') ? after.replaceAll('\n', '\r\n') : after }],
        { kind: 'edited', title: note.name, from: '' },
      );
    });
  }

  /** An earlier change, marked in its notes the same way as when it was approved. */
  async change(id: string) {
    const { item, files } = await this.history.changed(id);
    return { ...item, notes: files.map(marked) };
  }

  async search(query: string) {
    return search(await this.reader.notes(), query, 16).map(({ note, section, excerpt }) => ({
      path: note.path,
      section: section.path.join(' > '),
      excerpt,
    }));
  }

  async preview(id: string, changes: Change[]) {
    return (await this.work(id, changes)).preview;
  }

  approve(id: string, changes: Change[], version: string) {
    return this.inOrder(async () => {
      const { title } = await this.load(id);
      const { from, files, preview } = await this.work(id, changes);
      if (preview.version !== version)
        throw new ChangeError('The note has changed since you opened this. Check the change again.');
      await this.history.save(files, { kind: 'approved', title, from });
      await this.vault.files.remove(`${this.folder}/${id}`);
    });
  }

  reject(id: string) {
    return this.inOrder(async () => {
      await this.load(id);
      await this.vault.files.remove(`${this.folder}/${id}`);
    });
  }

  undo(id: string) {
    return this.inOrder(() => this.history.undo(id));
  }
}
