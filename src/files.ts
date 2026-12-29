import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

/** Where the notes are kept: a folder on the Mac, or a database online. Paths are relative and use "/". */
export interface Files {
  /** Every Markdown file, without hidden folders. */
  list(): Promise<string[]>;
  read(path: string): Promise<string>;
  /** Adds a new file. False if there already is one, which is never overwritten. */
  create(path: string, content: string): Promise<boolean>;
  remove(path: string): Promise<void>;
}

/** Whether `list` could return this path. Checked before writing to a path that came from somewhere else. */
export const isNotePath = (path: string) =>
  path.endsWith('.md') && !/[\\\0]/.test(path) && path.split('/').every((part) => part && !part.startsWith('.'));

/** AI tools on the Mac follow these files. Suggestions can't create them, and a change from the online version always needs the user's yes. */
export const isInstructions = (path: string) =>
  /^(CLAUDE|AGENTS|GEMINI)(\.local)?\.md$/iu.test(path.split('/').at(-1)!);

export class DiskFiles implements Files {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async list() {
    const entries = await readdir(this.root, { recursive: true, withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.endsWith('.md')) // isFile() is false for symlinks, so none lead outside
      .map((e) => relative(this.root, join(e.parentPath, e.name)).split(sep).join('/'))
      .filter((path) => !path.split('/').some((part) => part.startsWith('.')))
      .sort();
  }

  read(path: string) {
    return readFile(join(this.root, path), 'utf8');
  }

  async create(path: string, content: string) {
    try {
      await writeFile(join(this.root, path), content, { flag: 'wx' }); // wx never overwrites
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    }
  }

  /** Replaces a note, or adds it. Never leaves it half-written. */
  async write(path: string, content: string) {
    if (!isNotePath(path)) throw new Error(`Not a path for a note: ${path}`);
    const target = join(this.root, path);
    await mkdir(dirname(target), { recursive: true });
    const folder = relative(await realpath(this.root), await realpath(dirname(target)));
    if (folder.split(sep)[0] === '..') throw new Error(`Outside the vault: ${path}`);
    await writeFile(`${target}.tmp`, content);
    await rename(`${target}.tmp`, target);
  }

  async remove(path: string) {
    await rm(join(this.root, path));
  }

  /** The inbox folder as `list` spells it. Fails if it is not a folder inside the vault. */
  async folder(name: string, option: string) {
    const target = join(this.root, name);
    const info = await stat(target).catch(() => undefined);
    const path = info ? relative(await realpath(this.root), await realpath(target)) : relative(this.root, target);
    if (!path || path.startsWith('..')) throw new Error(`${option} must be a folder inside the vault.`);
    if (!info?.isDirectory()) throw new Error(`${option} "${path}" is not a folder in the vault.`);
    return path.split(sep).join('/');
  }
}
