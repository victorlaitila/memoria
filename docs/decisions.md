# Decisions

The important choices behind Memoria, newest first. Each says what was decided, why, and what was rejected. If a decision changes, add a new one and mark the old one as replaced. Don't rewrite it.

## 26. The code is public, but not open source

*2027-01-02*

- **Decision:** all rights are reserved. Anyone may read the code and run it on their own computer to try it out, and has to ask for any other use.
- **Why:** it can be shown and tried, and every choice about its future stays open. More can be allowed later, but a permission is hard to take back.
- **Limits:** the text doesn't stop anyone from copying, and GitHub lets people fork public repositories.
- **Rejected:** MIT, which lets anyone sell their own version. A non-commercial licence, which gives away more than is needed now.

## 25. The dashboard is online only

*2027-01-01, finishes what 24 announced*

- **Decision:** the dashboard on the Mac is removed, with its app, its web server, its conflict screen and approving, editing and undoing through git. On the Mac, git only keeps old versions of the notes.
- **Why:** the owner uses only the online one. Keeping both meant more code to secure and test, and opening the old app by mistake would have started a second sync.
- **What is lost:** suggestions can't be approved without the internet, and the Connections page no longer shows AI tools that run on the Mac. Their access is in their own settings. Without the online version, suggestions have to be handled by hand.
- **Tests:** those for approving, editing and undoing now run against the online storage. `cloud/check.ts` covers the login, other websites and the page itself.
- **Rejected:** keeping it as a spare. It would need the same care as before, and the code stays in git.

## 24. The Mac syncs once a day, without an app

*2026-12-31, changes how 7 is started and where the user decides*

- **Decision:** macOS starts a small program at 12:00 and at login. It syncs once and stops. The same program can be run by hand, and then asks about conflicts in the Terminal. How notes are compared and combined stays the same.
- **Why:** the owner uses only the online dashboard, so the Mac needs just a copy. A program that stops after each sync can't hang or be quit by mistake, and the next start is a fresh one. Syncing every minute was never needed.
- **Accepted:** up to a day of notes may be missing on the Mac. Edits on the Mac can take as long to reach the online version, and conflicts are a little more likely. Running the sync by hand before and after working with the notes on the Mac avoids both.
- **Decisions stay on the Mac:** choosing online would let someone who got in there approve their own change to a file like `CLAUDE.md`, see 8.
- **Own copy of the code:** the program runs from a copy made when it is installed, so unfinished work can't touch real notes. It has to be installed again after an update.
- **Limits:** if macOS never starts the program, nothing tells the user.
- **Rejected:** a running program that waits for the next sync, a window for decisions, and showing the last sync online. Each adds parts for something rare.
- **Next:** the dashboard on the Mac, its app and its conflict screen are removed when the daily sync has proved reliable.

## 23. Plain code checks the structure of all notes

*2026-12-31*

- **Decision:** the dashboard looks through all notes each time it loads them, and lists what is wrong with their structure on the Home page: links that lead nowhere, notes that nothing links to, two notes with the same name, unreadable details and table rows outside a table. It changes nothing.
- **Why:** the checks on a suggestion only see that change. Edits made by hand, synced notes and larger imports can break something elsewhere. Working it out each time means there is nothing to start, store or keep up to date.
- **Limits:** it doesn't know whether a fact is true or in the right note. AI tools never see the result, because it can name notes that are hidden from them.
- **Rejected:** correcting problems automatically, because a wrong correction would be harder to notice than the problem.

## 22. Related lines are asked about once

*2026-12-31, changes a part of 10*

- **Decision:** when an AI tool has answered for at least one related line, lines that come up later don't hold the suggestion back. The second AI still sees them, and the approval screen lists the ones that the tool didn't check.
- **Why:** each correction brought up new lines around it. A small update from ChatGPT got three lists in a row and was never saved. The exact checks still have to be answered every time, because they are few and don't grow like that.
- **Also:** a suggestion can add a new section at the end of a note, table rows go inside the table, and the log says why a suggestion was refused, without anything from the notes.
- **Limits:** a careless tool can answer for one line and skip the rest. The user then sees them as not checked. A tool that corrects every listed line, and confirms none, is asked again about new ones. The Mac version has no second AI.
- **Rejected:** letting a tool send back lines with hidden links, to be filled in by Memoria. It would have loosened the lock from 14. The tool is told to replace only the text around the link.

## 21. Gemini is recognised by the page that Google makes for it

*2026-12-30, replaces the part of 20 about adding Gemini by hand*

- **Decision:** Gemini signs in like ChatGPT and Claude, without an ID and secret to copy. Memoria accepts only the kind of page that Google makes for a person's own custom app in Gemini, and access can go only to the address of that same custom app. It still needs its own scope.
- **Why:** the first real connection showed that Gemini does introduce itself with a page, although Google's guide says otherwise. Each person's page has its own address, so only the end of it may vary.
- **Limits:** Google hasn't documented the form of these addresses, so a change there would stop new connections. Memoria can't tell whose Gemini is asking. If someone sent the owner a link from their own Gemini and the owner allowed it, they would get the notes in Gemini's scope. The approval page warns about this, and `setup.md` tells how to end such a connection.
- **Rejected:** accepting every page or address on Google's websites, because other apps use them too. Keeping the script from 20. It also protected against links from other people's Gemini, but it added steps, and ChatGPT and Claude have the same risk.

## 20. Gemini has its own scope, and the owner adds it by hand

*2026-12-30, adding by hand is replaced by 21*

- **Decision:** Gemini can connect only if the owner has set a scope for it and added it with `cloud/add-gemini.ts`, which makes an ID and a secret and saves only the secret's hash. The whole return address has to match.
- **Why its own scope:** custom apps in Gemini need its history setting, and then Google may use chats for training and people may review some of them. ChatGPT and Claude still share one scope.
- **Why by hand:** ChatGPT and Claude prove who they are with a page on their own website. Gemini doesn't support that, and receives access through a Google website that many other apps use too. So trusting the website, as with the others, could give the notes to a stranger's app.
- **Limits:** the script writes the sign-in library's own format, so an update of the library could break it. The local check runs the script and would show that.
- **Rejected:** open registration, which Google's guide prefers. Anyone could then register an app called Gemini.

## 19. Cloudflare deploys every merge to main

*2026-12-30*

- **Decision:** Cloudflare watches `main` and runs `cloud/release.sh` after every merge. It runs the tests, deploys, checks from outside that the version is closed to others, and goes back to the previous version if it isn't. Other branches are never built.
- **Why:** the manual steps were easy to forget, and the online version could differ from `main`.
- **What it means for security:** whoever can merge to `main` can change the online version, and so reach the notes. The protection of `main` and the owner's GitHub login now guard the vault too.
- **Limits:** a faulty version can be online for up to about half a minute before it is taken back. The check doesn't know which version answers, so it has to pass three times in that time, and a short network problem can take back a good version. The check covers access, not every function. The Mac app is still updated by hand.
- **Rejected:** GitHub Actions. It would need a Cloudflare key stored on GitHub that can replace the online version, and its logs are public in a public repository.

## 18. An independent agent reviews every change before a release

*2026-12-30*

- **Decision:** the `reviewer` agent in `.claude/agents/` reads the uncommitted change with a fresh context and answers OK or CHANGES NEEDED. It changes nothing. After two rounds of fixes, open findings go to the owner. The release skill includes it. Changes reach `main` only through a pull request, which the owner merges, and only `main` is deployed.
- **Why:** the AI that writes the code also checked it, and the owner had to trust that. The automatic checks can't judge privacy, missing decisions or weakened tests.
- **Tested:** in a copy with six planted mistakes, of which the automatic checks found none, it found all six. On the real change it found two bugs that the author had missed.
- **Changed 2026-12-31:** the script `review.sh` in the release skill runs the agent on a temporary copy, with only the commands it needs and no connected tools. It has no editing tools and no connection to real notes, and other checks can run meanwhile. Rejected: letting it write and run its own scripts, because following the code has been enough and the freedom would be greater than the need.
- **Limits:** the copy is not a locked room. The tests it runs are ordinary programs, and some git commands can write a file, so it is still also told not to change anything. An OK is no proof, so tests and the owner's approval of a release stay.
- **Later:** starting it on GitHub for each pull request, and merging without the owner when it finds nothing. Login, access, sync and the review rules themselves should then still wait for the owner.
- **Rejected:** a general review tool, which doesn't know this app's rules.

## 17. The reviewer names the source of each new fact, and long reviews are split

*2026-12-30. Changes how decision 11 asks for its answer.*

- **Problem:** the first larger real suggestion had a detail about a company that the user never said. With only a verdict to give, the reviewer passed it. It also gave a false alarm about a plan that simply moves with a new date.
- **Decision:** for a new line, the reviewer first lists each fact and whether it was said, is old, or comes from nowhere. A long suggestion is split into questions of about 12 new or 36 old lines, asked at the same time. The time limit is now 40 seconds. An answer counts only for the lines that its question asked about, and up to three skipped lines are asked about once more. A suggestion that needs more than six questions is saved as not checked.
- **Result:** in `npm run eval:review`, it found all 14 mistakes, with no false alarms in 10 good changes. Before that, it missed the made-up detail in both the real suggestion and a new test like it.
- **Cost:** a normal review uses about 55 neurons, and that large suggestion about 550 instead of 180. The free amount is 10,000 a day.
- **Limit:** after it was used up, Cloudflare refused requests for longer than the documented reset at midnight UTC. It worked again after about 24 hours.

## 16. Old "as of" dates are an exact check, and a suggestion can have ten changes

*2026-12-30, after the first larger real suggestion*

- **Problem:** the AI tool added new facts to a section that said "As of" an earlier day, was shown that line, and confirmed it as still right. The suggestion also used all five changes that were allowed, so there was no room for more corrections.
- **Decision:** plain code compares the date with the newest one in the text that the change adds to the same section. The limit is now ten changes.
- **Also:** an unchanged remark such as "no answer yet" is pointed out when the list item above it changed. The AI tool confirmed one of those as well, and the reviewer missed it in a long note.
- **Limits:** only dates like 2030-01-10 are compared, and only common English wordings of open remarks are known. A date inside a list item is only about that item, so it is left alone.

## 15. Only notes are saved in the history

*2026-12-29*

- **Decision:** before an approval or a sync, Memoria saves edits made elsewhere, but only in `.md` files. It used to save every file in the vault.
- **Why:** git keeps what it has saved. A private attachment that was in the folder for a moment would stay in the history after it was deleted, and go along if the vault was ever pushed or shared.
- **Cost:** Memoria keeps no old versions of attachments or settings. The user can still save those with git.
- **Limit:** files that were saved before this change stay in the history.

## 14. Links to hidden notes are locked

*2026-12-29, after a security review before publishing*

- **Decision:** when an AI tool replaces text, links to notes that it may not see are covered first, so a change can't match, move or remove them. New notes are shown line by line when approving, instead of formatted.
- **Why:** a tool that had been misled could test guesses about a hidden name and learn from the error message, or add an unclosed link that uncovered the next one. Formatted text also left out parts of code blocks and link addresses, so the user could approve something they hadn't seen.
- **Cost:** a tool can't correct a sentence by replacing the link in it too. The user can do that in the dashboard.
- **Rejected:** refusing every change to a note that has a hidden link, because many notes have one.

## 13. Suggestions can create notes, in existing folders only

*2026-12-29*

- **Decision:** a suggestion can include a new note, together with changes to others, such as a link to it. The AI tool chooses the name, folder and text. Memoria writes the metadata, with the type that all notes in the folder share, if they do.
- **Why:** news about a new topic was saved as plain text that the user had to place. Existing folders keep the structure in the user's hands.
- **Against clutter:** the tool is told to create notes only for topics that will grow. Related lines show where the topic is already mentioned, and a new note that nothing links to is questioned.
- **Safety:** a name like CLAUDE.md is refused, because AI tools on the Mac follow those files. If the name belongs to a hidden note, only the user is told.
- **Rejected:** letting suggestions rename, move or delete notes. That is rarer, and harder to check at a glance.

## 12. Exact checks for what an AI doesn't notice

*2026-12-29*

- **Decision:** plain code looks for lost links and numbers, links to missing notes, amounts of money, and secrets such as card numbers and passwords. The AI tool can confirm the first three. Secrets are always refused, before the inbox or the second AI sees them.
- **Why:** no model in the reviewer test noticed a lost link or number, and exact rules cost nothing. In 12 earlier sets of changes to real notes, there were no false alarms.
- **Privacy:** the answers use only what the tool can see. A link to a hidden note gets the same answer as one to a note that doesn't exist.
- **Limits:** numbers written as words are not checked, and neither are facts without a number or link. Secrets are recognised by their form, so an unusual one can get through. Medical details have no fixed form, so only the instructions to the AI cover them.

## 11. The reviewer is Qwen 3.8 27B, and gives a verdict on every line

*2026-12-29*

- **Decision:** the reviewer gets the changed notes and the related lines, numbered, and has to answer with a verdict for each line. If it skips one, the review doesn't count. It has 25 seconds.
- **Why this way:** asked only to list problems, the models either skimmed over lines or thought for longer than 25 seconds. With a verdict on every line and thinking switched off, an answer takes 1 to 3 seconds, and a skipped line is noticed.
- **Why this model:** of four at Cloudflare, tested with 9 known mistakes and 5 good changes, it missed 2 and gave no false alarms. GPT-OSS 120B missed 3 with 2 false alarms and took 8 seconds, Gemma 4 26B missed 3 with 4, and GLM 4.7 Flash missed 7 with 2.
- **Lost facts are not its job:** no model noticed a lost link or number. An exact comparison can, so that belongs to the fixed checks. After that, it found all 12 mistakes in a larger set (`npm run eval:review`).
- **Limits:** it can be wrong, so it only warns. The free amount is 10,000 neurons a day. When it is used up, suggestions are saved as not checked until midnight UTC, and nothing is billed.

## 10. AI tools have to answer for related lines before a suggestion is saved

*2026-12-29*

- **Problem:** a suggestion could fit its place and still make another line wrong. In one real case, a line was replaced, and four other lines that were now outdated stayed.
- **Decision:** when an AI tool sends a change, Memoria applies it in memory and looks for lines that mention the same things or are next to a replaced line. The tool has to change each of them or confirm that it is still right. Only then is the suggestion saved.
- **Why:** the tool is still in the conversation, so it can fix the change or ask the user. A plain word search is enough to find candidates, because the tool judges them. In that real case the first version found four of the five outdated lines. The fifth was in a linked note, so linked notes are now also compared with the lines around the change. In `npm run eval:suggest`, problems fell from 13 to 0 or 1 out of 32 checks, with two different models. A weaker model sometimes asks the user instead of saving.
- **Limit:** the AI can wrongly say that a line is still right, and a line about the same thing in completely different words can be missed.
- **Rejected:** only warning the user when they approve, which leaves the work to them.

## 9. The connected AI writes, a separate AI reviews

*2026-12-29. Decision 11 has the details of the reviewer.*

- **Decision:** ChatGPT or Claude writes the suggestion. A model at Cloudflare reviews it before it reaches the inbox, and the tool gets one chance to fix what the reviewer finds. The reviewer only points out problems and never changes anything. If it fails or is slow, the suggestion is saved as not reviewed.
- **Why:** the tool in the conversation knows what the user meant and can ask. A separate reviewer doesn't repeat the writer's mistakes as easily. Cloudflare already stores the notes, and its free amount is enough for this.
- **Rejected:** letting the Cloudflare model write everything, which loses both the conversation and the independent review. It can still suit text typed straight into the dashboard later.

## 8. Changes online to files like CLAUDE.md need a yes on the Mac

*2026-12-28*

- **Why:** AI tools on the Mac follow those files, so a break-in online could otherwise reach the Mac as instructions.

## 7. Three-way sync, started by the Mac

*2026-12-28*

- **Decision:** the Mac remembers each note as it was when both sides last agreed, and compares both with that. Separate edits are combined, and real conflicts go to the user.
- **Why:** both sides can be used while the other is off.
- **Rejected:** the last change wins, which loses edits silently.

## 6. Cloudflare Access for the owner's login

*2026-12-28*

- **Why:** no own passwords to protect. The Worker still checks the signed login and the email itself.
- **Rejected:** building a login.

## 5. Hosting on Cloudflare's free plan

*2026-12-28*

- **Decision:** a Worker checks who is asking, and a Durable Object with SQLite keeps the notes and does the work with them.
- **Why:** free, no server to run, and it works while the Mac is off. Search needs more than the 10 ms a free Worker gets per request, so it runs in the Durable Object.
- **Rejected:** a server at home, and a tunnel to the Mac, which was used first.
- **Accepted:** the notes are not end-to-end encrypted, because search needs readable text.

## 4. AI tools suggest, the user approves

*2026-12-28*

- **Why:** a chat can misunderstand or be misled by something it has read.
- **Rejected:** letting AI tools edit notes. More automation may come later, when suggestions have proved reliable.

## 3. Keyword search, no embeddings

*2026-12-28*

- **Why:** good enough for a small vault, with no index or extra service to maintain. `npm run eval:search` measures it, so this can be revisited with facts.

## 2. MCP as the way in

*2026-12-28*

- **Why:** one server works with many AI tools. They get short excerpts first and read more only when needed, which saves tokens and shares less.
- **Rejected:** a plugin for each tool, or giving a tool the whole vault.

## 1. Markdown files are the original

*2026-12-28*

- **Why:** readable anywhere, also without Memoria.
- **Rejected:** a database as the original.
