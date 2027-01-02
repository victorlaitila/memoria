# Memoria

**One memory for all your AI apps.** Tell ChatGPT that your plans have changed, and Claude knows it too. Nothing is saved until you approve it.

[![Watch the demo: Memoria, one memory for all your AI apps](docs/images/video.jpg)](https://youtu.be/827WBtQCVJk)

## Why you would want it

Your AI apps don't talk to each other, so you keep repeating yourself.

- **You start from zero.** One app knows your job, your projects and how you like things done. Open another, and you explain it all again.
- **Old facts stay around.** A date moves, and some app still plans with the old one.
- **Your memory is scattered.** Each app remembers different things about you, and it's hard to see what, or to take it with you.

Memoria puts that memory in one place that belongs to you. Your AI apps can use it, but only you can change it.

## One sentence, and everything follows

This is the story in the video. You tell ChatGPT:

> Our first customer won't start without offline mode, so the app launch moves from March to the week of 10 May. Update Memoria.

Memoria looks for everything else that this touches:

| What you had planned | What the news means |
|---|---|
| Launch on 11 March | New date |
| Offline mode comes after the launch | Now it has to come first |
| Show the app live at a talk in Lisbon in March | No longer possible, the launch comes later |
| Half marathon on 15 May | Still true, but now in launch week |
| A week off after the launch | Still right |

You approve the changes on your phone. Later you ask Claude, in a new chat: *"What should I watch out for this spring?"* It already knows about the launch, the talk and the race.

## You stay in control

![The inbox, where one piece of news corrects two notes and waits for approval](docs/images/inbox.png)

- **Nothing changes without you.** AI apps can only suggest. You see exactly what would change, and approve, edit or reject it. You can also undo it later.
- **You choose what AI apps can see.** They get only the folders you allow. Everything else stays hidden, even the names of notes in links.
- **Mistakes are caught early.** Before a suggestion reaches you, fixed rules look for lost details and refuse passwords and card numbers. Then a second AI looks for outdated lines, contradictions and made-up facts.
- **Your memory stays yours.** It is a folder of ordinary text files (Markdown) that you can open, move and back up without Memoria.

What an AI app reads is sent to the company behind it, as with anything you type in a chat. The [security section](docs/architecture.md#security) tells how access is protected, and what the limits are.

## Is it for you?

**Yes, if** you use more than one AI app, want to decide what they know about you, and don't mind setting up a small project of your own.

**Not yet, if** you want something to install and sign in to. Each person runs their own Memoria, and the setup takes some technical skill.

| Works with | |
|---|---|
| **ChatGPT, Claude and Gemini** | Through your own online version, on Cloudflare's free plan. You approve changes on your phone or computer |
| **Claude Code and other apps that support [MCP](https://modelcontextprotocol.io)** | Directly on your computer |

## Try it in two minutes

This lets Claude Code read a few made-up notes. You need Node.js 24 and Claude Code.

```bash
git clone https://github.com/victorlaitila/memoria.git && cd memoria && npm install
```

```bash
claude mcp add memoria -- node "$PWD/src/index.ts" --vault "$PWD/test/fixtures/vault" --allow Career --allow Projects
```

Start `claude` in the same folder and ask: *"What is my notice period, according to Memoria?"*

Ready for your own notes, the dashboard and your phone? Follow the [setup guide](docs/setup.md).

## How it works

```mermaid
flowchart LR
  chat[ChatGPT, Claude, Gemini] -->|read and suggest| online[Online version<br>Cloudflare]
  code[Claude Code] -->|read and suggest| mac[Mac version]
  mac <-->|daily sync| online
  mac --- vault[(Your notes<br>Markdown and git)]
  you[You] -->|approve, edit, undo| online
```

- **Small answers.** AI apps search first and get short excerpts, so they read only what they need.
- **Related lines.** When something changes, Memoria finds other lines that could now be wrong. The AI has to correct or confirm them, and you see any that it skipped.
- **Two copies.** The online version works while your computer is off. A Mac can keep a copy that syncs once a day, and edits made on both sides are combined.
- **Few parts.** TypeScript on Node.js without a build step, a dashboard in plain HTML, CSS and JavaScript, and a Cloudflare Worker with a Durable Object.

Want to know more?

- [Architecture](docs/architecture.md): the parts, the flows and the security
- [Decisions](docs/decisions.md): what was chosen, why, and what was rejected
- [Setup](docs/setup.md): how to run it with your own notes

## For developers

```bash
npm test                 # the app
npm run eval:search      # does search find the right note?
npm run eval:suggest     # does a real AI leave the notes correct? Uses Claude Code
npm run eval:review      # does the second AI find known mistakes? Uses Cloudflare
```

Memoria is a personal project in daily use. This repository has only the app. All names and notes in it are made up, and real notes never belong here.
