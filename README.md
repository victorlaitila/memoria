# Memoria

An MCP server that gives AI tools access to a personal knowledge vault made of Markdown files. The AI finds and reads only the parts it needs, instead of loading everything.

- **The files are the source of truth.** On your computer there is no database and no index, so edits show up immediately.
- **You choose what each tool can see.** Access is limited to the folders and notes you list, and nothing is available by default.
- **Answers show how reliable they are.** Results include each note's status and sources, and flag sections with open questions.
- **AI tools can't change your notes.** Access is read-only by default. If you switch it on, chats can suggest exact changes, and only you can approve them.

## Tools

| Tool | Returns |
|---|---|
| `overview` | A short map of the available notes |
| `search` | The best matching sections, as short excerpts with status and sources |
| `read` | One note, or one section of it |
| `suggest` | Saves a suggested addition or correction to the inbox. Off by default |

## Use it

Requires Node.js 24 or later, which runs the TypeScript directly, so there is no build step.

```bash
npm install
```

For Claude Code, using the made-up demo vault:

```bash
claude mcp add memoria --scope user -- node "$PWD/src/index.ts" --vault "$PWD/demo-vault" --allow Career --allow Projects
```

For apps that use an `mcp.json` file, such as LM Studio:

```json
{
  "mcpServers": {
    "memoria": {
      "command": "node",
      "args": ["/path/to/memoria/src/index.ts", "--vault", "/path/to/vault", "--allow", "Career"]
    }
  }
}
```

`--allow` takes a folder or a single note, relative to the vault, and can be repeated. The server refuses to start if an entry matches nothing. Connect the same vault twice with different lists to give two tools different access.

### Let chats suggest updates

Add `--suggest <folder> --client <name>` to switch on the `suggest` tool:

```bash
node src/index.ts --vault /path/to/vault --allow Career --suggest Inbox --client ChatGPT
```

Each suggestion becomes a new file, marked as unverified, with the text quoted. The server never overwrites or deletes anything, and stops at 50 waiting suggestions. The folder can't be one that is also allowed for reading, so unreviewed suggestions never show up in answers.

A suggestion can include exact changes: text to add to a section, text to replace, or a whole new note. They are checked first, so a chat gets an error if the section doesn't exist or the text doesn't match. Memoria also looks for other lines that the change could make wrong. The chat has to correct each one or confirm that it is still right before the suggestion is saved. The same goes for links and numbers that would disappear, links to notes that don't exist, and amounts of money. Anything that looks like a password or a card, account, ID or policy number is refused. In the online version, a second AI at Cloudflare then checks the result, and the approval screen shows what it found.

### Review suggestions

The dashboard has four places. Home shows what is new, Notes has every folder and a search, Connections shows what each AI tool can see and do (give each one a name with `--client`), and Inbox has the suggestions, with each change marked in the note itself. You can read the whole vault here, except the inbox folder, but approved suggestions can only change the folders you pass with `--allow`. You can approve, edit or reject it, and undo it later. Every note also has an Edit button for changing it yourself. Approved changes and your own edits are listed in the Inbox, and each one opens to show what it changed.

```bash
cd /path/to/vault && git init && echo "Inbox/Suggestion - *" >> .gitignore
npm run dashboard -- --vault /path/to/vault --allow Career --inbox Inbox
```

Then open http://localhost:4747. The vault needs its own git repository, because every approval and edit is saved as a version. Edits you made elsewhere are saved separately first. Without the `.gitignore` line, rejected suggestions would stay in the history.

On a Mac, `mac/build.sh` with the same options builds `~/Applications/Memoria.app`. Opening the app starts the dashboard, quitting it stops the dashboard, and it opens in the background when you log in.

If a note changes between showing and approving, nothing is saved and you see the new result first. The dashboard only accepts connections from the same computer. It can't create, rename or delete notes, and the metadata at the top of a note is only changed for the date.

Treat suggestions as untrusted: a chat can misunderstand you, or be influenced by a web page it has read.

## Online version

`cloud/` runs the same code on Cloudflare's free plan, so it works while the Mac is off. The notes and their history are in a Durable Object's database.

- AI tools connect to `/mcp` with OAuth. Only the owner can approve a connection.
- The dashboard is at `/app/`. Cloudflare Access protects `/app` and `/authorize`, and the Worker checks the login and the owner's email again.
- The Mac syncs once a minute while the dashboard runs with `--sync <address>`, using a key that only it has. Changes to different parts of a note are combined. If both sides changed the same text, many notes disappear at once, or instructions such as `CLAUDE.md` change online, the user chooses in the Inbox on the Mac.

Settings are in `cloud/.dev.vars.example`. `cloud/check.ts` tests the whole version locally, and that an online one is closed to others.

For how the parts work together and why, see [the architecture](docs/architecture.md).

## Vault format

Any folder of Markdown files works. Optional frontmatter adds `type`, `status`, `updated`, `sources`, `aliases` and `tags`. Notes with `type: source` rank below the notes built from them.

## Limits

- Whatever the AI reads is sent to that AI's provider, unless the model runs locally.
- The allow list covers this server only. A tool with its own access to your files can still open the vault directly.
- Wikilinks to notes that aren't allowed are shown as `[hidden note]`. Names written as plain text are not hidden.
- Search matches keywords, not meaning, and works best in the language of the notes.

## Development

```bash
npm test
npm run typecheck
npm run eval
npm run eval:suggest
npm run eval:review
```

`npm run eval:suggest` has a real AI save made-up news with Claude Code, which counts towards your usage limits. It then checks that nothing outdated is left in the notes. `npm run eval:review` tests the second AI with known mistakes. It uses the free daily amount at Cloudflare, and suggestions are not checked when that runs out. `npm run eval` checks whether search finds the right note for a list of questions. To use your own vault, keep the questions in `eval/questions.local.json`, which git ignores:

```bash
npm run eval -- --vault /path/to/vault --allow Career eval/questions.local.json
```
