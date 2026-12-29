import { createHash } from 'node:crypto';

export const hash = (content: string) => createHash('sha256').update(content).digest('hex');

/** A short code for something that an AI tool has to confirm. */
export const codeOf = (content: string) => hash(content).slice(0, 6);
