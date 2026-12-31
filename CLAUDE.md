# Memoria (the app)

Lets AI tools read a private vault of Markdown notes and suggest changes that the user approves. Start with [README.md](README.md) and [docs/architecture.md](docs/architecture.md).

## Decisions

Record every important decision about the app in [docs/decisions.md](docs/decisions.md), in the same commit as the change: what was decided, why, and what was rejected. Important means that it affects the architecture, security, privacy, data or cost, or that someone could later ask "why not the other way?". Read the log before proposing something that may already have been decided. Update `docs/architecture.md` when a flow or a part changes.

## Rules

- AI tools never change notes. Only the user's approval does.
- Only made-up notes and people in code, tests, docs and demos. Nothing about the real user or their vault, including names, addresses and settings. Real settings live in files that git ignores.
- Never print or commit keys.
- Never push to `main`. Every change goes through a pull request, which the owner merges.
- Reliability comes before new features. A fix must not add complexity that causes new kinds of problems.
- Add as little code as possible: no new dependency or option without a need.
- Some tests use up daily limits, such as those with the second AI. Run them when they are needed, not out of habit.
- Nothing important may exist only in a chat. Before a longer chat ends, save new rules, decisions, scripts and open work where the next one finds them.

## Look and texts

- The dashboard is black with a soft mint green, rounded, minimal and clean. No blue or purple, and nothing that looks like a generic AI-made page. It has to be easy to read and work on every device.
- Write in simple language, in the dashboard and in the documents.
- Public texts give no exact costs, no weak test results and no "built with" lines about AI tools.

## Checks

```bash
npm run format && npm run typecheck && npm test
```

To put a change online, follow the `release` skill. It tests the online version locally first, and afterwards checks that it is closed to others.
