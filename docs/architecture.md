# Architecture

Memoria lets AI tools use a private vault of Markdown notes without being able to change it. This page explains the parts, the main flows and why it is built this way. For setup, see [setup](setup.md).

## The rules everything follows

1. **The notes are plain Markdown files.** They stay readable without Memoria.
2. **AI tools can read and suggest, never change.** Only the user's approval changes a note.
3. **Each tool sees only the folders it is given.** Nothing is available by default.
4. **Nothing is lost silently.** Every change can be undone, and real conflicts are shown to the user.

## Overview

```mermaid
flowchart LR
  subgraph mac [Mac]
    vault[(Markdown notes<br>and git history)]
    local[Dashboard]
    stdio[Local MCP server]
  end
  subgraph cloud [Cloudflare]
    worker[Worker<br>checks who is asking]
    store[(Durable Object<br>notes and history)]
  end
  claude[Claude Code] -->|read and suggest| stdio --> vault
  local --> vault
  daily[Daily sync] --> vault
  local <-.->|old sync, until it is removed| worker
  daily <-->|sync key| worker
  chatgpt[ChatGPT, Claude] -->|read and suggest<br>OAuth| worker
  phone[Dashboard on the phone] -->|Cloudflare login| worker
  worker --> store
```

The Mac and Cloudflare run the same code for searching, suggesting and approving. Only the storage differs:

| | Mac | Online |
|---|---|---|
| Notes | Files on disk (`DiskFiles`) | SQLite (`SqlStore`) |
| History | git (`GitHistory`) | SQLite (`SqlStore`) |
| Starts from | `src/index.ts`, `src/dashboard.ts`, `src/sync-mac.ts` | `cloud/src/index.ts` |

## From a chat to a changed note

```mermaid
sequenceDiagram
  actor User
  participant AI as ChatGPT
  participant M as Memoria
  participant R as Second AI at Cloudflare
  participant D as Dashboard
  User->>AI: "Remember that…"
  AI->>M: search and read
  M-->>AI: matching sections, allowed folders only
  AI->>M: suggest, with an exact change if possible
  M-->>AI: not saved yet, these lines could now be wrong, or something got lost
  AI->>M: suggest again, with those corrected or confirmed
  M->>R: does anything look wrong?
  R-->>M: a verdict on every line
  M-->>AI: if there are problems, one chance to fix them
  M->>M: save to the inbox
  D-->>User: the note with the change marked
  User->>D: approve, edit or reject
  D->>M: approve this exact version
  M->>M: change the note and save the history
```

- If the note changed after the user saw it, nothing is saved and the new result is shown first.
- If the AI couldn't say exactly where the text belongs, the user chooses the note and section.
- Finding those lines is a word search (`src/related.ts`). Judging them is up to the AI, which knows the conversation. It is asked once. Lines that it skips, or that come up later, are listed on the approval screen.
- A suggestion can add to a section, replace text, add a new section at the end of a note, or create a note.
- The log says what happened to each suggestion, such as saved, sent back or refused and why. It never has names or text from the notes.
- Links to hidden notes are locked. A change can't touch them, and a guess about what they say gets the same answer whether it is right or wrong.
- New notes are shown line by line like other changes, with link addresses, so nothing in them is out of sight.
- A new note goes in a folder that the AI can already see. Memoria writes its metadata, and undoing removes it, unless something was written in it since.
- Exact checks (`src/checks.ts`) find links and numbers that disappear, links that lead nowhere, old "as of" dates, open remarks under a line that changed, and amounts of money. The AI has to fix or confirm them, and the approval screen shows what is left. Passwords and card, account, ID and policy numbers are refused before anything is saved.
- The second AI (`src/reviewer.ts`) looks for outdated lines, contradictions and made-up details. It runs only in the online version, sees the changed notes and the related lines without the names of hidden notes, and can't change anything. If it doesn't answer, the suggestion is saved and marked as not checked.
- Suggestions are never searchable, so unreviewed text can't come back as if it were a fact.

## Health check

The dashboard also checks the structure of all notes (`src/health.ts`), wherever a change came from. The Home page lists what needs attention, such as a link that leads nowhere, and nothing when all is well. Only the user sees it.

## Sync

The Mac starts every sync: at 12:00, at login, and when the user runs `~/.config/memoria/sync`. The program syncs once and stops. It remembers each note as it was when both sides last agreed (the base), and compares both sides with that.

```mermaid
flowchart TD
  start[A note differs] --> who{Which side changed<br>since the base?}
  who -->|one side| copy[Copy it to the other side]
  who -->|both| merge{Different parts<br>of the note?}
  merge -->|yes| combine[Combine them]
  merge -->|no| ask[The user chooses<br>on the Mac]
  copy --> many{More than five<br>deletions at once?}
  many -->|yes| ask
  many -->|no| save[Save]
  combine --> save
```

Both sides check right before writing that the note is still the version that was compared. If not, the next round handles it. Every sync first saves the edits made on the Mac in the git history, so what it replaces can be found again. Online changes to files such as `CLAUDE.md` always wait for the user, because AI tools on the Mac follow them.

If the user has to choose, or the sync still fails after five tries, a notification on the Mac says so. Running the sync in the Terminal then shows the differences and asks.

The dashboard on the Mac can still sync every minute with `--sync`. The daily sync replaces it, and the two should not be used together.

## Security

| Way in | Who | Protection | Can do |
|---|---|---|---|
| `/mcp` | AI tools | OAuth, approved by the owner after logging in. Only ChatGPT and Claude can ask, and Gemini if the owner has set a scope for it | Read allowed folders, suggest. Gemini has its own scope |
| `/app/`, `/authorize` | The owner | Cloudflare Access, then the Worker checks the signed login and the email again | Everything in the dashboard |
| `/sync/` | The Mac | A random 256-bit key. Cloudflare has only its hash | Everything |
| `localhost:4747` | This Mac | Listens on this computer only, and refuses requests from other websites | Everything in the dashboard |

Known limits:

- Notes that an AI tool reads are sent to its provider.
- The online notes are not end-to-end encrypted, so Cloudflare could technically read them. Search needs readable text. The second AI also runs at Cloudflare, and gets the notes that a suggestion changes.
- A chat can be misled by something it has read. It can then make bad suggestions, which is why the user approves each one, and why the approval shows where links really lead.
- The sync key and the owner's Cloudflare account each open everything. So does the owner's GitHub account, because Cloudflare deploys every merge to `main` (`cloud/release.sh`). Someone who got in could also change notes that AI tools on the Mac read later.
- A connection ends when it hasn't been used for 30 days.

## Decisions

Why it is built this way, and what was rejected: [decisions](decisions.md).

## Not built yet

- Renaming and deleting notes in the dashboard, and creating them without a suggestion
- Different access for every AI tool online: ChatGPT and Claude share one list of folders
- One model that turns plain-text suggestions into exact changes
