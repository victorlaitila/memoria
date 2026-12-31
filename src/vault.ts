import { basename } from 'node:path';
import { parse } from 'yaml';
import type { Files } from './files.ts';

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
  /** The notes that `sources`, `related` and other metadata link to. */
  metaLinks: string[];
  keywords: string[];
  body: string;
  sections: Section[];
};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value : value == null ? [] : [value]).map(String);
const text = (value: unknown) => (value == null ? undefined : String(value));
const unlink = (value: string) => value.replace(/^\[\[(.*)\]\]$/, '$1');

/** Case, Unicode form (macOS file names) and a trailing .md don't matter when looking something up. */
export const normalise = (value: string) => value.normalize('NFC').trim().toLowerCase().replace(/\.md$/, '');

/** The note that a link leads to, without its folder, heading and display text. Tables write the "|" as "\\|". */
export const linkName = (inside: string) => basename(inside.split(/[|#]/)[0]!.replace(/\\$/, '').trim());
export const linksIn = (text: string) =>
  [...text.matchAll(/\[\[([^[\]\n]+)\]\]/g)].map((match) => linkName(match[1]!)).filter(Boolean);

export const HIDDEN = '[hidden note]';

/** Stands in for hidden text while a change is worked out. Notes and suggestions don't use this character. */
export const COVER = '\uE000';

/** Note names can be revealing too, so links to anything outside the allow list lose their name. */
const hideLinks = (raw: string, visible: Set<string>, hide = (_link: string) => HIDDEN) =>
  raw.replace(/\[\[([^\]]+)\]\]/g, (link, inside: string) => {
    if (inside.includes('[[') || inside.includes('\n')) return hide(link); // an unclosed link must not uncover the next one
    const target = inside.split(/[|#]/)[0]!.trim();
    return !target || visible.has(normalise(linkName(inside))) ? link : hide(link); // without a target, it is a heading in the same note
  });

export function splitSections(body: string, noteName: string): Section[] {
  const sections: Section[] = [{ path: [], level: 0, text: '', start: 0, end: 0 }];
  const open: { level: number; title: string }[] = [];
  let fence: string | undefined;
  const lines = body.split('\n');
  for (const [number, line] of lines.entries()) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark && (!fence || fence === mark)) fence = fence ? undefined : mark;
    const heading = fence ? null : /^(#{1,6})\s+(\S.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      while (open.length && open.at(-1)!.level >= level) open.pop();
      open.push({ level, title: heading[2]!.trimEnd() });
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
    metaLinks: linksIn(match?.[1] ?? ''),
    keywords: [...strings(meta.aliases), ...strings(meta.tags)],
    body,
    sections: splitSections(body, name),
  };
}

export class Vault {
  readonly files: Files;
  private readonly allow: string[];

  /** `allow` lists folders or notes, relative to the vault. Nothing else can be reached. */
  constructor(files: Files, allow: string[]) {
    this.files = files;
    this.allow = allow.map((entry) => normalise(entry).replace(/^\.\//, '').replace(/\/+$/, ''));
  }

  isAllowed(path: string, entries = this.allow) {
    const target = normalise(path);
    return entries.some((entry) => target === entry || target.startsWith(entry + '/'));
  }

  protected redact(raw: string, visible: Set<string>) {
    return hideLinks(raw, visible);
  }

  /** The text with every hidden link covered up, and everything else still in the same place. */
  async cover(raw: string) {
    const visible = (await this.files.list()).filter((path) => this.isAllowed(path));
    const names = new Set(visible.map((path) => normalise(basename(path))));
    return hideLinks(raw, names, (link) => COVER.repeat(link.length));
  }

  /** Every note name in the vault, for checking links. Never show these to a connected tool. */
  async allNames() {
    return (await this.files.list()).map((path) => basename(path, '.md'));
  }

  /** Fails on a mistyped entry instead of silently giving less access than intended. */
  async check(): Promise<number> {
    if (!this.allow.length) throw new Error('Nothing is allowed. Add at least one --allow <folder or note>.');
    const paths = await this.files.list();
    for (const entry of this.allow) {
      if (!paths.some((path) => this.isAllowed(path, [entry])))
        throw new Error(`--allow "${entry}" matches no notes in the vault.`);
    }
    return paths.filter((path) => this.isAllowed(path)).length;
  }

  // shortcut: rereads every allowed note per call, so edits show at once; cache by mtime when calls get slow
  /** `instead` has other contents for some paths, to see the notes as they would be after a change. */
  async notes(instead = new Map<string, string>()): Promise<Note[]> {
    const existing = await this.files.list();
    const nameOf = (path: string) => normalise(basename(path));
    const added = [...instead.keys()].filter((path) => !existing.includes(path) && this.isAllowed(path));
    const allowed = [...existing.filter((path) => this.isAllowed(path)), ...added];
    // A new note with the name of a hidden one must not uncover the links to the hidden one.
    const hidden = new Set(added.length ? existing.filter((path) => !this.isAllowed(path)).map(nameOf) : []);
    const visible = new Set(allowed.filter((path) => existing.includes(path) || !hidden.has(nameOf(path))).map(nameOf));
    return Promise.all(
      allowed.map(async (path) =>
        parseNote(path, this.redact(instead.get(path) ?? (await this.files.read(path)), visible)),
      ),
    );
  }
}

/** Every note except those in one folder. Only for the user's own dashboard, never for a connected tool. */
export class WholeVault extends Vault {
  private readonly except: string;

  constructor(files: Files, except: string) {
    super(files, []);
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
