# Memoria

**One memory for all your AI apps, and it stays up to date.** Tell ChatGPT that your plans have changed, and Claude knows it too. You approve every change.

https://github.com/user-attachments/assets/3d99d2e4-8306-44c8-bd77-d914b10bb8b3

## Why you would want it

Your AI apps don't talk to each other. You explain the same things to each of them, and when something changes, they go on using old facts.

Memoria gives them one shared memory about you: your work, your projects, your plans and how you like things done.

- **Say it once.** What you tell one app, the others can use too.
- **It stays up to date.** When you mention something new in a chat, the app can suggest an update to your memory. Memoria also finds what else the news changes.
- **You have the last word.** An update is saved only when you approve it.

## One sentence updates everything

You tell ChatGPT:

> Our first customer won't start without offline mode, so the app launch moves from March to the week of 10 May. Update Memoria.

Memoria finds the other plans that this affects:

| Your plan | What the news means |
|---|---|
| Launch on 11 March | New date |
| Offline mode comes after the launch | Now it has to come first |
| Show the app live at a talk in March | No longer possible |
| Half marathon on 15 May | Now in launch week |
| A week off after the launch | Still right |

You approve the update on your phone. Later you ask Claude: *"What should I watch out for this spring?"* It already knows.

## You stay in control

![The inbox, where one piece of news updates two notes and waits for approval](docs/images/inbox.png)

- **See every change first.** Approve it, edit it or reject it. You can also undo it later.
- **Choose what AI apps can see.** They get only the folders you allow.
- **Get help with spotting mistakes.** Every update is checked for lost details and lines that no longer fit. In the online version, a second AI checks it too.
- **Keep what is yours.** Your memory is a folder of ordinary text files that you can open and move without Memoria.

What an AI app reads is sent to the company behind it, just like your chats. See [how your memory is protected](docs/architecture.md#security).

## Try it

Memoria works with ChatGPT, Claude, Gemini and Claude Code. The quickest way to try it is to let Claude Code read a few made-up notes. You need Node.js 24 and Claude Code.

```bash
git clone https://github.com/victorlaitila/memoria.git && cd memoria && npm install
```

```bash
claude mcp add memoria -- node "$PWD/src/index.ts" --vault "$PWD/test/fixtures/vault" --allow Career --allow Projects
```

Start `claude` in the same folder and ask: *"What is my notice period, according to Memoria?"*

The [setup guide](docs/setup.md) shows how to use your own notes, the phone and the other apps. Each person runs their own Memoria, so it takes some technical skill.

**Want to use it for real?** [Open an issue](https://github.com/victorlaitila/memoria/issues) and ask, because the licence covers only trying it on your own computer.

## How it works

```mermaid
flowchart LR
  chat[ChatGPT, Claude, Gemini] -->|read and suggest| online[Online version<br>Cloudflare]
  code[Claude Code] -->|read and suggest| mac[Mac version]
  mac <-->|daily sync| online
  mac --- vault[(Your notes<br>Markdown and git)]
  you[You] -->|approve, edit, undo| online
```

AI apps connect through [MCP](https://modelcontextprotocol.io), an open standard. Memoria is written in TypeScript and runs on Node.js and Cloudflare Workers, with few dependencies and no build step.

- [Architecture](docs/architecture.md): the parts, the flows and the security
- [Decisions](docs/decisions.md): what was chosen, why, and what was rejected

## Licence

All rights reserved. See [LICENSE](LICENSE).
