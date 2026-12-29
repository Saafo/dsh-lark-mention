<p align="center">
  <img src="icon.svg" width="64" height="64" alt="Lark Mentions icon" />
</p>

<h1 align="center">dsh-lark-mention</h1>

<p align="center">
  English | <a href="README.zh.md">中文</a>
</p>

<p align="center">
  A <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness (DSH)</a> plugin that adds a Lark / Feishu <code>@</code> picker and automatic pasted-link unfurling to the composer.
</p>

<p align="center">
  <img src="assets/demo-mention.svg" alt="Lark Mentions @ picker and serialized output" width="840" />
</p>

<p align="center">
  <img src="assets/demo-unfurl.svg" alt="Pasted Lark link unfurling into a titled reference chip" width="840" />
</p>

- **Type `@`** to pick from **Lark groups**, **Lark people** (directory search + existing DMs), and **Lark docs**.
- **Paste a Lark link** at the end of a draft to resolve its title and replace the raw URL with a titled reference chip.

Both features rely on your local [`lark-cli`](https://github.com/larksuite/cli). Every chip serializes to readable text carrying the title and Lark primary IDs, so the agent can fetch messages or documents directly with `lark-cli`.

## Install

Install from GitHub into your DSH `web` profile:

```bash
dsh plugin --profile web add github:Saafo/dsh-lark-mention
```

Or install from a local checkout:

```bash
dsh plugin --profile web add link:/path/to/dsh-lark-mention
```

The bundle is enabled by default. Reload the DSH window once so the browser module registers.

### Prerequisites

- DSH `>=0.2.1-rc.2`
- [`lark-cli`](https://github.com/larksuite/cli) installed and signed in with a user identity (`lark-cli whoami` shows `available: true`)

```bash
npx @larksuite/cli@latest install
npx skills add larksuite/cli -g -y
lark-cli config init --new
lark-cli auth login --recommend
```

After installation, DSH gains a **Settings → Lark mentions** card that reports `lark-cli` install, app config, and sign-in status, with one-click copy commands and a **Check again** button. If `lark-cli` is missing or signed out, typing `@` shows a single setup hint row; once you sign in, clicking **Check again** or reopening `@` recovers without reloading the page.

> **Why two install commands?** `@larksuite/cli` installs the `lark-cli` binary itself, while `skills add` installs the `lark-*` Agent Skills into `~/.claude/skills` (or `~/.agents/skills`) so the model knows which subcommands to invoke.

## Reference Format

Menu items and chips carry the same JSON payload:

```json
{"k":"chat","id":"oc_…","t":"Product Engineering"}
{"k":"user","id":"ou_…","t":"Alex Chen","d":"Platform","u":"oc_…"}
{"k":"doc","id":"<token>","t":"Q4 Release Checklist","u":"https://acme.larkoffice.com/docx/<token>"}
```

When sent, chips serialize to readable inline mentions matching the active DSH UI language (English or Chinese):

```text
@Product Engineering (Lark group oc_…)
@Alex Chen (Lark user ou_…, DM oc_…)
@Sam Lin (Lark DM oc_…, peer ou_…)
@"Q4 Release Checklist" (Lark doc https://acme.larkoffice.com/docx/<token>)
```

The agent can pass those IDs straight to `lark-cli`:

| Reference | Read target | Command |
|---|---|---|
| Group | Group messages | `lark-cli im +chat-messages-list --chat-id <id>` |
| Person | Messages in groups | `lark-cli im +messages-search --sender <id>` |
| Person | Direct messages | `lark-cli im +chat-messages-list --chat-id <dm>` |
| Document | Document body | `lark-cli docs +fetch --token <token>` |

## Pasted-Link Unfurling Rules

- Matches links on `feishu.cn`, `larksuite.com`, `larkoffice.com`, and `doubao.com` (with or without a tenant subdomain) under `/docx/`, `/doc/`, `/docs/`, `/wiki/`, `/sheets/`, `/base/`, `/bitable/`, `/slides/`, `/mindnote/`, `/file/`, `/drive/folder/`, and `/drive/file/`.
- Token length must be 20–40 characters; query parameters such as `?from=…` are allowed.
- **Trailing links only**: the URL must sit at the end of the draft (followed only by optional whitespace), so rewriting never jumps the caret while editing earlier text.
- **Newly pasted links only**: a URL already present in the previous draft is left untouched. That prevents `Cmd+Z` / `Ctrl+Z` undo from immediately turning the link back into a chip.
- **CAS-guarded by `draftRev`**: if the draft changes while `drive +inspect` is in flight, the rewrite is dropped.
- If `drive +inspect` fails or returns an empty title, nothing in the draft is changed.

## Configuration

The host resolves `lark-cli` automatically across `PATH`, `fnm`, `nvm`, `asdf`, `mise`, `volta`, Homebrew, `~/.local/nodejs/*`, and `npm root -g`, and runs its `run.js` entry through DSH's own Node binary (`process.execPath`). Normal installations need no configuration.

If `lark-cli` lives in a non-standard location (for example inside a container image or custom prefix), set `larkCli` in your profile's `cordis.patch.yml`:

```yaml
- id: dsh-lark-mention
  config:
    larkCli: /path/to/lark-cli
```

| Option | Purpose |
|---|---|
| `larkCli` | Install prefix, `scripts/run.js` path, or executable path (overrides `DSH_LARK_CLI` env var) |
| `nodePath` | Node binary used to run `run.js` (defaults to `process.execPath`) |

## Project Structure

```text
package.json        Bundle manifest (dsh.bundle.patch + dsh.client.platform=web)
cordis.patch.yml    Mounts the host plugin into the profile
lib/index.js        Host: locates lark-cli and serves /dsh-lark-mention-api/*
lib/client.js       Browser: @ trigger source, link unfurler, and settings card (hand-authored, zero build step)
locale/             Market title, description, and language-specific detail pointers
assets/             Vector SVG demos used in README
tests/smoke.mjs     Offline unit/integration suite + optional live lark-cli checks
ARCHITECTURE.md     Public DSH seams, trade-offs, and upgrade regression checklist
CHANGELOG.md        Release history
```

Host HTTP routes (same-origin checked):

```text
GET      /dsh-lark-mention-api/chats?q=      Cached group roster, filtered locally
GET      /dsh-lark-mention-api/people?q=     Merged directory search + existing DMs
GET      /dsh-lark-mention-api/docs?q=       docs +search, cached by query
GET      /dsh-lark-mention-api/inspect?url=  drive +inspect (type, title, token)
GET      /dsh-lark-mention-api/status        lark-cli readiness & identity (60s TTL, ?refresh=1)
GET/POST /dsh-lark-mention-api/log           Bounded diagnostic ring buffer (when DEBUG = true)
```

## Testing

```bash
npm run check       # Syntax check + offline test suite (no lark-cli required)
npm run test:live   # Also exercises live routes against your signed-in lark-cli
```

To include the live document-title assertion, pass any accessible document URL via environment variable:

```bash
DSH_LARK_TEST_DOC_URL="https://<tenant>.larkoffice.com/docx/<token>" npm run test:live
```

## Troubleshooting

- Host failures log `[dsh-lark-mention] /dsh-lark-mention-api/... failed: …` in DSH logs.
- For client diagnostics, set `DEBUG = true` in [lib/client.js](lib/client.js) and open `GET /dsh-lark-mention-api/log`.
- If the `@` sections do not appear after installing, reload the window once and check **Settings → Lark mentions**.

## Known Limitations

- **Message bubble rendering**: DSH's transcript renderer (`projectUserText`) only recognizes `@[label](dsh-session:…)`, `@name`, and `/command`, so references serialize to readable `@name (Lark …)` text rather than custom widgets.
- **Chip icons**: DSH exposes `session`, `file`, and `folder` chip appearances; groups and people reuse `session`.
- **Static labels**: Chip labels are captured at insertion time and are not clickable or retroactively renamed.
- **Multi-link pastes**: Only a trailing newly pasted URL is unfurled; earlier links in the same paste stay plain text.
- **Scope**: Read-only lookup only — the plugin never sends messages, summarizes chats, or caches message bodies.

## License

[MIT](LICENSE)
