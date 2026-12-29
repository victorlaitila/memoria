# Memoria

**A private memory that ChatGPT, Claude and other AI tools share, and that only you can change.**

AI tools forget who you are between chats, or keep their own scattered memories that you can't check. Memoria keeps one knowledge bank about you in plain Markdown. Any connected AI tool can look things up in it. When you tell a chat something new, the tool suggests an exact change, and you approve it on your phone or computer.

![The inbox, where a suggested change is marked in two notes](docs/images/inbox.png)

## Two parts

| | What it is | Where |
|---|---|---|
| **The app** | The MCP server, the dashboard, the sync and the checks | This repository |
| **The vault** | The notes themselves: career, projects, preferences and plans | Private. Never in this repository |

The app works with any folder of Markdown files. All names and notes in this repository are made up, for the tests.

## What it does

- **Finds only what is needed.** AI tools get short excerpts through [MCP](https://modelcontextprotocol.io) and read more only if they have to, which saves tokens and shares less.
- **Limits what each tool sees.** Access is a list of folders. Links to other notes are shown as `[hidden note]`.
- **Never lets an AI change a note.** Tools can only suggest. Approving, editing and undoing happen in the dashboard.
- **Makes suggestions safe to approve.** See below.
- **Works on the phone too.** It runs on a Mac, and on Cloudflare's free plan for phones and web chats. The two sync, and combine edits made on both sides.

## How a suggestion is checked

An AI often updates one line and leaves three others that now contradict it. So before a suggestion reaches the inbox:

1. **Related lines:** Memoria finds other lines that the news could make wrong. The AI has to correct or confirm each one.
2. **Exact checks:** plain code looks for lost links and numbers, broken links and amounts of money. Anything that looks like a password or an account number is refused.
3. **A second AI:** a separate model gives a verdict on every line, and the first AI gets one chance to fix what it finds.

The test for this gives a real AI made-up news, approves every suggestion without a look, and then searches the notes for mistakes. An early version without these checks left 13 mistakes in 32 checks. Now 1 to 3 remain in 48, in three runs with two models, even without the second AI.

## How it is built

```mermaid
flowchart LR
  chat[ChatGPT, Claude] -->|read and suggest| online[Online version<br>Cloudflare]
  code[Claude Code] -->|read and suggest| mac[Mac version]
  mac <-->|sync| online
  mac --- vault[(Private vault<br>Markdown and git)]
  you[You] -->|approve, edit, undo| mac & online
```

TypeScript on Node.js without a build step, a dashboard in plain HTML, CSS and JavaScript, and a Cloudflare Worker with a Durable Object. The Mac and the online version share the same code, and there are three runtime dependencies on the Mac and two more online.

- [Architecture](docs/architecture.md): the parts, the flows and the security
- [Decisions](docs/decisions.md): what was chosen, why, and what was rejected
- [Setup](docs/setup.md): how to run it with your own notes

## Try it

Needs Node.js 24. This connects Claude Code to the made-up notes from the tests, with read-only access to two folders:

```bash
npm install
claude mcp add memoria -- node "$PWD/src/index.ts" --vault "$PWD/test/fixtures/vault" --allow Career --allow Projects
```

Then ask: *"What is my notice period, according to Memoria?"*

## Tests

```bash
npm test                 # the app
npm run eval:search      # does search find the right note?
npm run eval:suggest     # does a real AI leave the notes correct? Uses Claude Code
npm run eval:review      # does the second AI find known mistakes? Uses Cloudflare
```

This is a personal project, built with Claude Code. The [decision log](docs/decisions.md) shows the thinking behind it.
