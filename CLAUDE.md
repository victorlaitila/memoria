# Memoria (the app)

Lets AI tools read a private vault of Markdown notes and suggest changes that the user approves. Start with [README.md](README.md) and [docs/architecture.md](docs/architecture.md).

## Decisions

Record every important decision about the app in [docs/decisions.md](docs/decisions.md), in the same commit as the change: what was decided, why, and what was rejected. Important means that it affects the architecture, security, privacy, data or cost, or that someone could later ask "why not the other way?". Read the log before proposing something that may already have been decided. Update `docs/architecture.md` when a flow or a part changes.

## Rules

- AI tools never change notes. Only the user's approval does.
- Only made-up notes and people in code, tests, docs and demos. Nothing about the real user or their vault, including names, addresses and settings. Real settings live in files that git ignores.
- Never print or commit keys.
- Add as little code as possible: no new dependency or option without a need.

## Checks

```bash
npm test && npm run typecheck
cd cloud && npm run dev   # then, in another terminal: node check.ts
```

Before anything goes online, `cloud/check.ts` has to pass locally. Afterwards, run it with the online address to check that the version is closed to others.
