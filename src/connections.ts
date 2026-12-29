import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { DiskFiles } from './files.ts';
import { Vault, type Note } from './vault.ts';

const schema = z.object({
  client: z.string(),
  allow: z.array(z.string()),
  tools: z.array(z.string()),
  started: z.string(),
  used: z.string().optional(),
});
type Report = z.infer<typeof schema>;

/** One AI tool, with the paths of the notes it can read. */
export type Connection = Omit<Report, 'allow'> & { sees: string[] };

const folderOf = (root: string) => join(root, '.memoria/connections');
const load = async (path: string) => schema.parse(JSON.parse(await readFile(path, 'utf8')));

/**
 * Each connection reports its own access when it starts, so the dashboard shows what is really in use and not a
 * list kept by hand. Returns a function to call whenever the tool uses the notes.
 */
export async function report(root: string, access: Pick<Report, 'client' | 'allow' | 'tools'>) {
  const folder = folderOf(root);
  const path = join(folder, `${encodeURIComponent(access.client)}.json`);
  const current: Report = { ...access, started: new Date().toISOString() };
  // A connection must keep working even if its report can't be saved.
  const save = async () => {
    try {
      await writeFile(`${path}.${process.pid}`, JSON.stringify(current, null, 2));
      await rename(`${path}.${process.pid}`, path);
    } catch (error) {
      console.error('[memoria] could not save the connection report:', error);
    }
  };
  await mkdir(folder, { recursive: true }).catch(() => {});
  await writeFile(join(root, '.memoria/.gitignore'), '*\n').catch(() => {}); // not part of the notes or their history
  current.used = await load(path).then(
    (before) => before.used,
    () => undefined,
  );
  await save();
  let queue = Promise.resolve();
  return () => {
    current.used = new Date().toISOString();
    queue = queue.then(save);
  };
}

/** Every reported connection, with the notes it can read. */
export async function connections(root: string, notes: Note[]): Promise<Connection[]> {
  const folder = folderOf(root);
  const names = (await readdir(folder).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
  const found = await Promise.all(
    names.map(async (name) => {
      try {
        const { allow, ...connection } = await load(join(folder, name));
        const scope = new Vault(new DiskFiles(root), allow);
        return [{ ...connection, sees: notes.filter((note) => scope.isAllowed(note.path)).map((note) => note.path) }];
      } catch (error) {
        console.error(`[memoria] ignoring the connection report ${name}:`, error);
        return [];
      }
    }),
  );
  return found.flat();
}
