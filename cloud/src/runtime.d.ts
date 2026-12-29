/** The parts of the Cloudflare runtime that index.ts imports. The full types clash with those of Node.js. */
declare module 'cloudflare:workers' {
  export const env: unknown;
  export class DurableObject {
    constructor(state: unknown, bindings: unknown);
    fetch?(request: Request): Promise<Response>;
  }
}
