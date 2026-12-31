import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as z from 'zod';
import { ChangeError } from './changes.ts';
import { merge } from './diff.ts';
import { isInstructions, isNotePath, type DiskFiles } from './files.ts';
import { hash } from './hash.ts';
import type { GitHistory } from './history.ts';
import { isSuggestion } from './suggestions.ts';
import { frontmatterLength } from './vault.ts';

/** `before` is the hash of the version being replaced, and null means that there is no such note. */
export type RemoteChange = { path: string; before: string | null; content: string | null };

/** The online version, as the Mac sees it. */
export interface Remote {
  hashes(): Promise<Record<string, string>>;
  contents(paths: string[]): Promise<Record<string, string>>;
  /** All or nothing. Throws a ChangeError if a note is no longer the version in `before`. */
  apply(changes: RemoteChange[]): Promise<void>;
}

/** A note where the user has to choose. A missing side means that it was deleted there. `held` is part of a large deletion, with no edits on the other side. */
export type Clash = { path: string; mac?: string; online?: string; version: string; held?: true };
export type Keep = 'mac' | 'online';

const saved = z.object({
  /** Every note as it was when both sides last agreed. */
  base: z.record(z.string(), z.string()),
  decided: z.record(z.string(), z.object({ keep: z.enum(['mac', 'online']), version: z.string() })),
  /** Notes in a large deletion, which wait for the user even if fewer are left. */
  held: z.array(z.string()),
});

/** More deletions than this at once are probably a mistake, such as a missing folder. */
const MAX_DELETIONS = 5;

/** Merges two versions of a note. Both sides update the date, so the later one is used. */
function mergeNotes(base: string, mac: string, online: string) {
  const dated = (content: string) => /^updated:.*$/m.exec(content.slice(0, frontmatterLength(content)))?.[0];
  const latest = [mac, online]
    .flatMap((content) => dated(content) ?? [])
    .sort()
    .at(-1);
  const same = (content: string) =>
    latest && dated(content) ? content.replace(dated(content)!, () => latest) : content;
  return merge(same(base), same(mac), same(online));
}

/** Keeps the vault on the Mac and the online version the same. */
export class Sync {
  private readonly files: DiskFiles;
  private readonly history: GitHistory;
  private readonly remote: Remote;
  private readonly statePath: string;
  private clashes: Clash[] = [];
  private last?: string;
  private problem?: string;
  private running?: Promise<void>;

  constructor(files: DiskFiles, history: GitHistory, remote: Remote, statePath: string) {
    this.files = files;
    this.history = history;
    this.remote = remote;
    this.statePath = statePath;
  }

  status() {
    return { last: this.last, problem: this.problem, clashes: this.clashes };
  }

  /** `alone` runs work while no approval or edit is being saved. */
  run(alone: <T>(work: () => Promise<T>) => Promise<T>): Promise<void> {
    this.running ??= this.round(alone)
      .then(
        () => {
          this.last = new Date().toISOString();
          this.problem = undefined;
        },
        (error: unknown) => {
          if (!(error instanceof ChangeError))
            console.error('[memoria] sync:', error instanceof Error ? error.message : error);
          this.problem = error instanceof ChangeError ? error.message : 'The sync failed.';
        },
      )
      .finally(() => (this.running = undefined));
    return this.running;
  }

  /** The user's choice for notes on the screen. It only counts for the versions they saw. */
  async resolve(chosen: { path: string; version: string }[], keep: Keep) {
    await this.running;
    const state = await this.load();
    if (
      !state ||
      chosen.some(
        ({ path, version }) => !this.clashes.some((clash) => clash.path === path && clash.version === version),
      )
    ) {
      throw new ChangeError('This note has changed again. Check it once more.');
    }
    for (const { path, version } of chosen) state.decided[path] = { keep, version };
    await this.store(state);
  }

  private async load() {
    try {
      return saved.parse(JSON.parse(await readFile(this.statePath, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error; // starting over with a damaged file could bring deleted notes back
    }
  }

  private async store(state: z.infer<typeof saved>) {
    await mkdir(dirname(this.statePath), { recursive: true });
    await writeFile(join(dirname(this.statePath), '.gitignore'), '*\n'); // not part of the notes or their history
    await writeFile(`${this.statePath}.tmp`, JSON.stringify(state));
    await rename(`${this.statePath}.tmp`, this.statePath);
  }

  private async round(alone: <T>(work: () => Promise<T>) => Promise<T>) {
    const earlier = await this.load();
    const state = earlier ?? { base: {}, decided: {}, held: [] };
    const hashes = await this.remote.hashes();
    if (!Object.keys(hashes).every(isNotePath)) throw new Error('the online version has a path that is not for a note');
    const isNew = Object.keys(hashes).filter(
      (path) => state.base[path] === undefined || hash(state.base[path]) !== hashes[path],
    );
    const fetched = isNew.length ? await this.remote.contents(isNew) : {};
    if (isNew.some((path) => fetched[path] === undefined || hash(fetched[path]) !== hashes[path]))
      throw new ChangeError('The online notes changed during the sync. Sync again.');
    await alone(() => this.combine(state, !earlier, hashes, fetched));
  }

  private async combine(
    state: z.infer<typeof saved>,
    first: boolean,
    hashes: Record<string, string>,
    fetched: Record<string, string>,
  ) {
    const { base } = state;
    const mac: Record<string, string> = Object.fromEntries(
      await Promise.all((await this.files.list()).map(async (path) => [path, await this.files.read(path)] as const)),
    );
    if (
      first &&
      Object.keys(mac).length &&
      Object.keys(hashes).length &&
      Object.entries({ ...mac, ...fetched }).some(([path]) => mac[path] !== fetched[path])
    ) {
      throw new ChangeError(
        'The Mac and the online version have different notes and have never been synced, so nothing was changed.',
      );
    }

    type Step = { path: string; mac?: string; online?: string; wanted?: string; version: string; decided: boolean };
    const steps: Step[] = [];
    const clashes: Clash[] = [];
    const differing = new Set<string>();
    for (const path of new Set([...Object.keys(base), ...Object.keys(mac), ...Object.keys(hashes)])) {
      const was = base[path];
      const here = mac[path];
      const online = hashes[path] === undefined ? undefined : (fetched[path] ?? was);
      if (here === online) {
        if (here === undefined) delete base[path];
        else base[path] = here;
        continue;
      }
      differing.add(path);
      const version = hash(JSON.stringify([here ?? null, online ?? null]));
      const decision = state.decided[path];
      const decided = decision?.version === version;
      const step = { path, mac: here, online, version, decided };
      if (decided) steps.push({ ...step, wanted: decision.keep === 'mac' ? here : online });
      else if (online === was) steps.push({ ...step, wanted: here });
      else if (isInstructions(path) && !first) clashes.push({ path, mac: here, online, version });
      else if (here === was) steps.push({ ...step, wanted: online });
      else {
        const merged =
          was === undefined || here === undefined || online === undefined ? undefined : mergeNotes(was, here, online);
        if (merged === undefined) clashes.push({ path, mac: here, online, version });
        else steps.push({ ...step, wanted: merged });
      }
    }

    // A moved note is deleted in one place and appears in another, so it isn't lost.
    const added = new Set(steps.filter((step) => base[step.path] === undefined).map((step) => step.wanted));
    const deletions = steps.filter(
      (step) => step.wanted === undefined && !step.decided && !isSuggestion(step.path) && !added.has(base[step.path]),
    );
    const held = new Set(state.held);
    const waiting = new Set(deletions.filter((step) => deletions.length > MAX_DELETIONS || held.has(step.path)));
    clashes.push(
      ...[...waiting].map(({ path, mac, online, version }) => ({ path, mac, online, version, held: true as const })),
    );
    this.clashes = clashes.sort((a, b) => a.path.localeCompare(b.path));
    state.held = [...waiting].map((step) => step.path);
    const ready = steps.filter((step) => !waiting.has(step));
    const done = ({ path, wanted }: Step) => {
      if (wanted === undefined) delete base[path];
      else base[path] = wanted;
      delete state.decided[path];
    };

    try {
      const push = ready.filter((step) => step.wanted !== step.online);
      if (push.length)
        await this.remote.apply(
          push.map(({ path, wanted }) => ({ path, before: hashes[path] ?? null, content: wanted ?? null })),
        );
      push.filter((step) => step.wanted === step.mac).forEach(done);

      const pull = ready
        .filter((step) => step.wanted !== step.mac)
        .sort((a, b) => Number(a.wanted !== undefined) - Number(b.wanted !== undefined)); // deletions first, so a changed capital letter works
      if (pull.length) {
        await this.history.saveOtherEdits(); // so everything the sync replaces can be found again
        for (const step of pull) {
          // Obsidian may have saved the note a moment ago. Then it is compared again in the next round.
          const now = await this.files.read(step.path).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return undefined;
            throw error;
          });
          if (now !== step.mac) continue;
          if (step.wanted === undefined) await this.files.remove(step.path);
          else await this.files.write(step.path, step.wanted);
          done(step);
        }
        await this.history.saveOtherEdits('Synced from the online version');
      }
    } finally {
      for (const path of Object.keys(state.decided)) if (!differing.has(path)) delete state.decided[path];
      await this.store(state);
    }
  }
}

/** The online version, reached over the internet with a key that only the Mac has. */
export class OnlineRemote implements Remote {
  private readonly address: string;
  private readonly key: string;

  constructor(address: string, key: string) {
    // The key goes along with every request.
    if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(address))
      throw new Error('--sync needs an address that starts with https://.');
    this.address = address;
    this.key = key;
  }

  private async call(action: string, body: unknown = {}) {
    let response: Response;
    try {
      response = await fetch(`${this.address}/sync/${action}`, {
        method: 'POST',
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
      });
    } catch {
      throw new ChangeError("The online version can't be reached.");
    }
    if (response.status === 401) throw new ChangeError("The online version doesn't accept this Mac's sync key.");
    if (response.status === 409) throw new ChangeError('The online notes changed during the sync. Sync again.');
    if (!response.ok) throw new Error(`the online version answered ${response.status} to ${action}`);
    return response.json();
  }

  async hashes() {
    return z.record(z.string(), z.string()).parse(await this.call('hashes'));
  }

  async contents(paths: string[]) {
    return z.record(z.string(), z.string()).parse(await this.call('contents', { paths }));
  }

  async apply(changes: RemoteChange[]) {
    await this.call('apply', { changes });
  }
}

const requests = {
  contents: z.object({ paths: z.array(z.string()) }),
  apply: z.object({
    changes: z.array(z.object({ path: z.string(), before: z.string().nullable(), content: z.string().nullable() })),
  }),
};

/** Answers the Mac's requests online. Whoever calls this has already checked the key. */
export async function answerSync(
  remote: Remote,
  action: string,
  text: string,
): Promise<{ status: number; body: unknown }> {
  try {
    const body: unknown = JSON.parse(text);
    if (action === 'hashes') return { status: 200, body: await remote.hashes() };
    if (action === 'contents') return { status: 200, body: await remote.contents(requests.contents.parse(body).paths) };
    if (action === 'apply')
      return { status: 200, body: (await remote.apply(requests.apply.parse(body).changes)) ?? {} };
    return { status: 404, body: {} };
  } catch (error) {
    if (error instanceof ChangeError) return { status: 409, body: {} };
    console.error('[memoria]', error);
    return { status: 500, body: {} };
  }
}
