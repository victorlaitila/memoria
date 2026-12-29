import { cp } from 'node:fs/promises';
import { join } from 'node:path';

export const FIXTURES = join(import.meta.dirname, 'fixtures/vault');

/** Copies the made-up notes, without what a server that has read them left behind. */
export const copyFixtures = (to: string) =>
  cp(FIXTURES, to, { recursive: true, filter: (path) => !path.includes('.memoria') });
