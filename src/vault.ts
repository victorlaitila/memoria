import { readdir, readFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { parse } from 'yaml';

export type Section = {
  /** Headings from the note's top-level heading down to this one, without the note name. */
  path: string[];
  level: number;
  /** Text under this heading, up to the next heading of any level. */
  text: string;
  /** Line numbers within the text that was split: this heading, and the next one. */
  start: number;
  end: number;
};

export type Note = {
  name: string;
  path: string;
  type?: string;
  status?: string;
  updated?: string;
  sources: string[];
  related: string[];
  keywords: string[];
  body: string;
  sections: Section[];
};

const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value == null ? [] : [value]).map(String);
const text = (value: unknown) => (value == null ? undefined : String(value));
const unlink = (value: string) => value.replace(/^\[\[(.*)\]\]$/, '$1');

/** Case, Unicode form (macOS file names) and a trailing .md don't matter when looking something up. */
export const normalise = (value: string) => value.normalize('NFC').trim().toLowerCase().replace(/\.md$/, '');

export const HIDDEN = '[hidden note]';

/** Note names can be revealing too, so links to anything outside the allow list lose their name. */
const hideLinks = (raw: string, visible: Set<string>) =>
  raw.replace(/\[\[([^\]|#]+)[^\]]*\]\]/g, (link, target: string) => (visible.has(normalise(basename(target.trim()))) ? link : HIDDEN));

export function splitSections(body: string, noteName: string): Section[] {
  const sections: Section[] = [{ path: [], level: 0, text: '', start: 0, end: 0 }];
  const open: { level: number; title: string }[] = [];
  let fence: string | undefined;
  const lines = body.split('\n');
  for (const [number, line] of lines.entries()) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark && (!fence || fence === mark)) fence = fence ? undefined : mark;
    const heading = fence ? null : /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      while (open.length && open.at(-1)!.level >= level) open.pop();
      open.push({ level, title: heading[2]! });
      const path = open.map((h) => h.title).filter((title, i) => i > 0 || normalise(title) !== normalise(noteName));
      sections.at(-1)!.end = number;
      sections.push({ path, level, text: '', start: number, end: 0 });
    } else {
      sections.at(-1)!.text += line + '\n';
    }
  }
  sections.at(-1)!.end = lines.length;
  return sections.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text || s.path.length);
}

const FRONTMATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/;
export const frontmatterLength = (content: string) => FRONTMATTER.exec(content)?.[0].length ?? 0;

export function parseNote(path: string, raw: string): Note {
  const content = raw.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const name = basename(path, '.md').normalize('NFC');
  const match = FRONTMATTER.exec(content);
  let meta: Record<string, unknown> = {};
  if (match) {
    try {
      const parsed: unknown = parse(match[1]!);
      if (parsed && typeof parsed === 'object') meta = parsed as Record<string, unknown>;
    } catch {
      // One badly formatted note must not make the whole vault unreadable.
      console.error(`[memoria] ignoring invalid metadata in ${path}`);
    }
  }
  const body = content.slice(match?.[0].length ?? 0).trim();
  return {
    name,
    path,
    type: text(meta.type),
    status: text(meta.status),
    updated: text(meta.updated),
    sources: strings(meta.sources).map(unlink),
    related: strings(meta.related).map(unlink),
    keywords: [...strings(meta.aliases), ...strings(meta.tags)],
    body,
    sections: splitSections(body, name),
  };
}

export class Vault {
  readonly root: string;
  private readonly allow: string[];

  /** `allow` lists folders or notes, relative to the vault. Nothing else can be reached. */
  constructor(root: string, allow: string[]) {
    this.root = root;
    this.allow = allow.map((entry) => normalise(entry).replace(/^\.\//, '').replace(/\/+$/, ''));
  }

  isAllowed(path: string, entries = this.allow) {
    const target = normalise(path);
    return entries.some((entry) => target === entry || target.startsWith(entry + '/'));
  }

  protected redact(raw: string, visible: Set<string>) {
    return hideLinks(raw, visible);
  }

  private async paths(): Promise<string[]> {
    const entries = await readdir(this.root, { recursive: true, withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.endsWith('.md')) // isFile() is false for symlinks, so none lead outside
      .map((e) => relative(this.root, join(e.parentPath, e.name)).split(sep).join('/'))
      .filter((path) => !path.split('/').some((part) => part.startsWith('.')))
      .sort();
  }

  /** Every note name in the vault, for checking links. Never show these to a connected tool. */
  async allNames() {
    return (await this.paths()).map((path) => basename(path, '.md'));
  }

  /** Fails on a mistyped entry instead of silently giving less access than intended. */
  async check(): Promise<number> {
    if (!this.allow.length) throw new Error('Nothing is allowed. Add at least one --allow <folder or note>.');
    const paths = await this.paths();
    for (const entry of this.allow) {
      if (!paths.some((path) => this.isAllowed(path, [entry]))) throw new Error(`--allow "${entry}" matches no notes in the vault.`);
    }
    return paths.filter((path) => this.isAllowed(path)).length;
  }

  // shortcut: rereads every allowed note per call, so edits show at once; cache by mtime when calls get slow
  async notes(): Promise<Note[]> {
    const allowed = (await this.paths()).filter((path) => this.isAllowed(path));
    const visible = new Set(allowed.map((path) => normalise(basename(path))));
    return Promise.all(allowed.map(async (path) => parseNote(path, this.redact(await readFile(join(this.root, path), 'utf8'), visible))));
  }
}

/** Every note except those in one folder. Only for the user's own dashboard, never for a connected tool. */
export class WholeVault extends Vault {
  private readonly except: string;

  constructor(root: string, except: string) {
    super(root, []);
    this.except = normalise(except);
  }

  override isAllowed(path: string) {
    return !normalise(path).startsWith(this.except + '/');
  }

  protected override redact(raw: string) {
    return raw;
  }
}

/** Notes matching a name or path. More than one means the name is ambiguous. */
export function findNotes(notes: Note[], wanted: string) {
  const key = normalise(wanted);
  return notes.filter((n) => normalise(n.name) === key || normalise(n.path) === key);
}

/** Looks up a heading by its full path first ("Work > Tools"), then by its own name. */
export function findSection(sections: Section[], heading: string): number {
  const wanted = normalise(heading);
  const exact = sections.findIndex((s) => s.path.length && normalise(s.path.join(' > ')) === wanted);
  return exact >= 0 ? exact : sections.findIndex((s) => s.path.length && normalise(s.path.at(-1)!) === wanted);
}

export const sectionNames = (note: Note) => note.sections.filter((s) => s.path.length).map((s) => s.path.join(' > '));

/** A section with everything nested under it, headings included. */
export function readSection(note: Note, heading: string): string | undefined {
  const start = findSection(note.sections, heading);
  if (start < 0) return undefined;
  const { level } = note.sections[start]!;
  const next = note.sections.findIndex((s, i) => i > start && s.level <= level);
  return note.sections
    .slice(start, next < 0 ? undefined : next)
    .map((s) => `${'#'.repeat(s.level)} ${s.path.at(-1)}\n\n${s.text}`.trim())
    .join('\n\n');
}
