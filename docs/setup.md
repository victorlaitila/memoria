# Setup

Needs Node.js 24 or later, which runs the TypeScript directly. Run `npm install` first.

The [licence](../LICENSE) lets you try Memoria on your own computer. Ask first if you want to put your own version online or use it for real.

## The vault

Any folder of Markdown files works. These fields at the top of a note are optional: `type`, `status`, `updated`, `sources`, `related`, `aliases` and `tags`. Notes with `type: source` rank below the notes built from them.

## Connect an AI tool on the same computer

```bash
claude mcp add memoria --scope user -- node /path/to/memoria/src/index.ts --vault /path/to/vault --allow Career --client "Claude Code"
```

For apps with an `mcp.json` file:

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

| Option | Meaning |
|---|---|
| `--vault` | The folder with the notes |
| `--allow` | A folder or note that the tool can read. Repeat it for more. Nothing else is available |
| `--client` | The tool's name in its suggestions |
| `--suggest` | The inbox folder. Without it, the tool can only read. It can't be inside an allowed folder. The suggestions reach the online dashboard with the next sync |

| Tool | What it does |
|---|---|
| `overview` | Shows a short map of the available notes |
| `search` | Finds the best matching sections, with status and sources |
| `read` | Reads one note, or one section of it |
| `suggest` | Saves a suggested change to the inbox |

## Online version

It runs on Cloudflare's free plan. To try it with made-up notes on your own computer:

```bash
cd cloud && npm install && cp .dev.vars.example .dev.vars
```

```bash
npm run dev
```

`node check.ts` then tests the whole version. The second AI always runs at Cloudflare, so it needs `npx wrangler login`.

To put it online:

1. Protect `/app` and `/authorize` with a Cloudflare Access application that lets in only you.
2. Copy `.dev.vars.example` to `.settings`, and fill in your own address, Access details and email.
3. Run `npm run deploy`, then `node check.ts <address>` to check that it is closed to others.
4. Connect ChatGPT or Claude to `<address>/mcp`.

Gemini needs a scope of its own first. Set `SCOPE_GEMINI` to the folders and notes that it can read, all inside `SCOPE`, and deploy. Then add a custom app in Gemini with `<address>/mcp`, and leave the client ID and secret empty.

To block Gemini at once, run `npx wrangler secret delete SCOPE_GEMINI`. That doesn't end its connections, so they would work again if you set it again. To end one for good:

1. List the connections with `npx wrangler kv key list --binding OAUTH_KV --remote --prefix grant:owner:`.
2. Look at each with `npx wrangler kv key get <name> --binding OAUTH_KV --remote --text`. Gemini's has a `clientId` that starts with `https://accountlinking.google.com/`.
3. Delete it with `npx wrangler kv key delete <name> --binding OAUTH_KV --remote`. Its last access ends within an hour.

To deploy every merge to `main` automatically, connect the repository in the Worker's settings at Cloudflare, under **Builds**:

| Setting | Value |
|---|---|
| Branch | `main` |
| Root directory | `cloud` |
| Build command | empty |
| Deploy command | `npm run release` |
| Builds for other branches | off |
| Build variable `PUBLIC_URL` | your address |

`cloud/release.sh` tests, deploys and checks the new version, and goes back to the previous one if it isn't closed to others. Changed settings still need `npm run deploy` once.

To sync with a Mac, the vault needs its own git repository, because every sync saves the edits made there as a version. Only notes (`.md` files) are saved, so attachments need a backup of their own. The ignore line keeps rejected suggestions out of the history:

```bash
cd /path/to/vault && git init && echo "Inbox/Suggestion - *" >> .gitignore
```

Keep a random key in `~/.config/memoria/sync.key` and add its hash to the settings, see `.dev.vars.example`. Then install the daily sync:

```bash
mac/install-sync.sh --vault /path/to/vault --sync https://your-address
```

It runs at 12:00 and at login. If the Mac is asleep at 12:00, it runs when the Mac wakes up. A notification tells if something is wrong or needs your decision. To sync at once, or to decide:

```bash
~/.config/memoria/sync
```

The sync uses its own copy of the code, so install it again after an update. The options are in `~/.config/memoria/sync`. The log is `~/Library/Logs/memoria-sync.log`.

To remove it, run `launchctl bootout gui/$(id -u)/local.memoria.sync` and delete `~/Library/LaunchAgents/local.memoria.sync.plist`.

## Tests

```bash
npm test                 # the app
npm run eval:search      # does search find the right note?
npm run eval:suggest     # does a real AI leave the notes correct? Uses Claude Code
npm run eval:review      # does the second AI find known mistakes? Uses Cloudflare
```

## Good to know

- What an AI tool reads is sent to its provider, unless the model runs locally.
- The allow list covers Memoria only. A tool with its own access to your files can still open the vault directly.
- Names of hidden notes are removed from links, but not from ordinary text.
- Search matches words, not meaning, and works best in the language of the notes.
- To test search with your own notes, put the questions in `eval/questions.local.json`, which git ignores, and run `npm run eval:search -- --vault /path/to/vault --allow Career eval/questions.local.json`.
