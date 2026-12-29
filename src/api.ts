import * as z from 'zod';
import { ChangeError, changesSchema } from './changes.ts';
import type { Review } from './review.ts';

/** Sent with every page and answer of the dashboard. */
export const HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
export const MAX_LENGTH = 200_000;

const id = z.string().max(300);
const change = z.object({ id });
const proposal = z.object({ id, changes: changesSchema });
const decision = proposal.extend({ version: z.string() });
const edit = z.object({ path: z.string().max(1000), text: z.string(), version: z.string() });
const note = z.object({ path: z.string().max(1000) });
const choice = z.object({
  notes: z.array(z.object({ path: z.string().max(1000), version: z.string() })).min(1),
  keep: z.enum(['mac', 'online']),
});
const question = z.object({ query: z.string().max(300) });

const actions: Record<string, (review: Review, body: unknown) => Promise<unknown>> = {
  preview: (review, body) => {
    const { id, changes } = proposal.parse(body);
    return review.preview(id, changes);
  },
  approve: (review, body) => {
    const { id, changes, version } = decision.parse(body);
    return review.approve(id, changes, version);
  },
  reject: (review, body) => review.reject(change.parse(body).id),
  undo: (review, body) => review.undo(change.parse(body).id),
  edit: (review, body) => {
    const { path, text, version } = edit.parse(body);
    return review.edit(path, text, version);
  },
  resolve: (review, body) => {
    const { notes, keep } = choice.parse(body);
    return review.resolve(notes, keep);
  },
  change: (review, body) => review.change(change.parse(body).id),
  note: (review, body) => review.note(note.parse(body).path),
  search: (review, body) => review.search(question.parse(body).query),
};

function parseJson(text: string): unknown {
  if (text.length > MAX_LENGTH) throw new ChangeError('That is too much text.');
  try {
    return JSON.parse(text);
  } catch {
    throw new ChangeError('The request could not be read.');
  }
}

/** Answers one request of the dashboard. Whoever calls this has already checked that it comes from the user. */
export async function answer(
  review: Review,
  method: string,
  action: string,
  text: string,
): Promise<{ status: number; body: unknown }> {
  try {
    if (method === 'GET' && action === 'state') return { status: 200, body: await review.state() };
    if (method !== 'POST' || !Object.hasOwn(actions, action)) return { status: 404, body: { error: 'Not found.' } };
    return { status: 200, body: (await actions[action]!(review, parseJson(text))) ?? {} };
  } catch (error) {
    if (error instanceof ChangeError) return { status: 409, body: { error: error.message } };
    if (error instanceof z.ZodError)
      return { status: 400, body: { error: 'Something is missing. Fill in every field.' } };
    console.error('[memoria]', error);
    return {
      status: 500,
      body: { error: 'Something went wrong, and the change may not be saved. Reload the page and check.' },
    };
  }
}
