---
name: release
description: Check Memoria and put a new version online. Use when a change to the app is finished and should be deployed, or when asked to release, deploy or publish it.
---

# Release Memoria

Stop at the first step that fails, and say what failed. Never skip a check to get further. Run steps 2, 3 and 4 at the same time, but start step 4 only when the type check is done, because both use the same file with made-up notes.

1. **Look at the change.** Run `git status` and `git diff`. Make sure that it has no personal details or keys, and that an important decision is in `docs/decisions.md`. If a flow or a part changed, `docs/architecture.md` has to match.
2. **Check the code.** Run `npm run format:check`, `npm run typecheck` and `npm test`. If search changed, also run `npm run eval:search`. If the rules for suggestions changed, run `npm run eval:suggest`, and for the second AI `npm run eval:review`. These two use up daily limits, so run them once and report the numbers as they are.
3. **Get an independent review.** Run `.claude/skills/release/review.sh`. It gives the `reviewer` agent a copy of the uncommitted change and prints its answer, usually in 1 to 3 minutes. Don't tell the agent what you think of the change. Fix what must be fixed, repeat step 2 and let it look again, at most twice. If you think that a finding is wrong, or something is still open after that, stop and let the user decide. Never skip a finding silently.
4. **Try the online version locally.** Run `cloud/check-local.sh`. It starts the online version with empty data, checks it and stops it. If the dashboard's look changed, also open it with made-up notes and look at it, on a phone-sized screen too.
5. **Open a pull request.** Never push to `main`. Commit on a new branch, push it and open a pull request that says what changes for the user, what the tests and the reviewer found, and what is left open. The user reads and merges it. Never merge it yourself.
6. **Follow the deployment after the merge.** Cloudflare deploys every merge to `main` with `cloud/release.sh`: it runs the tests, deploys, checks that the online version is closed to others, and goes back to the previous version if it isn't. Once the user says that it is merged, look at the result with `gh api repos/{owner}/{repo}/commits/main/check-runs`. If it failed, tell the user at once and say which version is online. Run `npm run deploy` in `cloud/` on an unchanged `main` only if a setting changed or Cloudflare can't deploy, and the user agrees. It needs the settings in `cloud/.settings`. Never print them.
7. **Check it yourself too.** In `cloud/`, run `node check.ts <online address>`. If this fails, tell the user at once and offer to go back with `npx wrangler rollback`.
8. **Update the Mac.** Switch to `main` and pull. If the sync changed, run `mac/install-sync.sh` again with the options in `~/.config/memoria/sync`, because it runs its own copy of the code. Never install it from another branch.

At the end, say what was released, the test results, what the reviewer found, and whether AI tools have to refresh their connection. They do when a tool's name, description or parameters changed.
