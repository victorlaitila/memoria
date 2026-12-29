---
name: release
description: Check Memoria and put a new version online. Use when a change to the app is finished and should be deployed, or when asked to release, deploy or publish it.
---

# Release Memoria

Stop at the first step that fails, and say what failed. Never skip a check to get further.

1. **Look at the change.** Run `git status` and `git diff`. Make sure that it has no personal details or keys, and that an important decision is in `docs/decisions.md`. If a flow or a part changed, `docs/architecture.md` has to match.
2. **Check the code.** Run `npm run format:check`, `npm run typecheck` and `npm test`. If search changed, also run `npm run eval:search`. If the rules for suggestions changed, run `npm run eval:suggest`, and for the second AI `npm run eval:review`. These two use up daily limits, so run them once and report the numbers as they are.
3. **Try the online version locally.** In `cloud/`, start `npm run dev` in the background, wait for port 4760, and run `node check.ts`. Stop the server afterwards.
4. **Ask before deploying,** unless the user already said yes to this release. Say what will change online.
5. **Deploy.** In `cloud/`, run `npm run deploy`. It needs the settings in `cloud/.settings`. Never print them.
6. **Check that it is closed to others.** In `cloud/`, run `node check.ts <online address>`. If this fails, tell the user at once and offer to go back with `npx wrangler rollback`.
7. **Restart the Mac app** if it is in use, because it runs the code in this folder.

At the end, say what was released, the test results, and whether AI tools have to refresh their connection. They do when a tool's name, description or parameters changed.
