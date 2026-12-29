# Architecture

Memoria lets AI tools use a private vault of Markdown notes without being able to change it. This page explains the parts, the main flows and why it is built this way. For setup, see the [README](../README.md).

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
  local <-->|sync every minute<br>sync key| worker
  chatgpt[ChatGPT, Claude] -->|read and suggest<br>OAuth| worker
  phone[Dashboard on the phone] -->|Cloudflare login| worker
  worker --> store
```

The Mac and Cloudflare run the same code for searching, suggesting and approving. Only the storage differs:

| | Mac | Online |
|---|---|---|
| Notes | Files on disk (`DiskFiles`) | SQLite (`SqlStore`) |
| History | git (`GitHistory`) | SQLite (`SqlStore`) |
| Starts from | `src/index.ts`, `src/dashboard.ts` | `cloud/src/index.ts` |

## From a chat to a changed note

```mermaid
sequenceDiagram
  actor User
  participant AI as ChatGPT
  participant M as Memoria
  participant D as Dashboard
  User->>AI: "Remember that…"
  AI->>M: search and read
  M-->>AI: matching sections, allowed folders only
  AI->>M: suggest, with an exact change if possible
  M->>M: check that the change fits, save to the inbox
  D-->>User: the note with the change marked
  User->>D: approve, edit or reject
  D->>M: approve this exact version
  M->>M: change the note and save the history
```

- If the note changed after the user saw it, nothing is saved and the new result is shown first.
- If the AI couldn't say exactly where the text belongs, the user chooses the note and section.
- Suggestions are never searchable, so unreviewed text can't come back as if it were a fact.

## Sync

The Mac starts every sync. It remembers each note as it was when both sides last agreed (the base), and compares both sides with that.

```mermaid
flowchart TD
  start[A note differs] --> who{Which side changed<br>since the base?}
  who -->|one side| copy[Copy it to the other side]
  who -->|both| merge{Different parts<br>of the note?}
  merge -->|yes| combine[Combine them]
  merge -->|no| ask[The user chooses<br>in the Inbox on the Mac]
  copy --> many{More than five<br>deletions at once?}
  many -->|yes| ask
  many -->|no| save[Save]
  combine --> save
```

Both sides check right before writing that the note is still the version that was compared. If not, the next round handles it. What the sync replaces on the Mac stays in the git history. Online changes to files such as `CLAUDE.md` always wait for the user, because AI tools on the Mac follow them.

## Security

| Way in | Who | Protection | Can do |
|---|---|---|---|
| `/mcp` | AI tools | OAuth, approved by the owner after logging in. Only ChatGPT and Claude can ask | Read allowed folders, suggest |
| `/app/`, `/authorize` | The owner | Cloudflare Access, then the Worker checks the signed login and the email again | Everything in the dashboard |
| `/sync/` | The Mac | A random 256-bit key. Cloudflare has only its hash | Everything |
| `localhost:4747` | This Mac | Listens on this computer only, and refuses requests from other websites | Everything in the dashboard |

Known limits:

- Notes that an AI tool reads are sent to its provider.
- The online notes are not end-to-end encrypted, so Cloudflare could technically read them. Search needs readable text.
- A chat can be misled by something it has read. It can then make bad suggestions, which is why the user approves each one, and why the approval shows where links really lead.
- The sync key and the owner's Cloudflare account each open everything. Someone who got in could also change notes that AI tools on the Mac read later.
- A connection ends when it hasn't been used for 30 days.

## Decisions

| Decision | Why | Instead of |
|---|---|---|
| Markdown files | Readable anywhere, no lock-in | A database as the original |
| MCP | One server works with many AI tools | A plugin for each tool |
| Small excerpts first, whole sections on request | Uses fewer tokens and shares less | Sending the whole vault |
| Keyword search | Good enough for a small vault, nothing to maintain | Embeddings, which would mean an index and another service |
| Suggestions with approval | A wrong change can't get in unnoticed | Letting the AI edit |
| Cloudflare Worker and Durable Object | Free, no server to run, works when the Mac is off | A server at home, or a tunnel to the Mac (used first) |
| The note work runs in the Durable Object | The free plan gives a Worker 10 ms per request, and search needs more | Doing everything in the Worker |
| Cloudflare Access for the login | No own passwords to protect | Building a login |
| Three-way sync | Works offline on both sides without overwriting | Last change wins |

## Not built yet

- Creating, renaming and deleting notes in the dashboard
- Different access for different AI tools online: they all share one list of folders
- One model that turns plain-text suggestions into exact changes
