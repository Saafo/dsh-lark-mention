# Changelog

## 0.3.1

- Resolve client `/dsh-lark-mention-api/*` requests as relative paths against `document.baseURI` so subpath reverse-proxy deployments keep their mount prefix.
- Show a dedicated host-unreachable state in Settings when `/status` fails instead of reporting `lark-cli not found`.
- Stop caching failed `/status` probes for 60s so recovery takes effect on the next check.

## 0.3.0

- Rename package to `@saafo/dsh-lark-mention` and switch license to MIT.
- Update the plugin icon to the new `@` + swift-wing design.
- Support `larkoffice.com` (with or without tenant subdomain), `doubao.com`, `/bitable/`, `/drive/folder/`, and `/drive/file/` links; render Drive folders with the `folder` chip appearance.
- Add same-origin enforcement on host `/dsh-lark-mention-api/*` routes.
- Fix untranslated `COPY.en.skillsHint`, update setup recovery hints, and remove dead code in `lib/client.js`.
- Add bilingual `README.md` / `README.zh.md` with SVG previews, wire `locale/*.json` `meta.detail`, and add GitHub Actions CI.

## 0.2.1-r.4

- Share `/status` probes between the settings card and the `@` picker so clicking **Check again** recovers the picker without reloading the page.
- Automatically retry stale or unavailable status when reopening `@`, while guarding against late prewarm responses overwriting a manual recheck.

## 0.2.1-r.3

- Rewrite `lark-cli` resolution to run the `realpath`-resolved `run.js` via DSH's own Node (`process.execPath`), covering Linux global prefixes and `npm root -g` fallback.
- Separate `missing` from `unrunnable` in `/status`, add `resolved` and `tried` diagnostics, and add `larkCli` / `nodePath` plugin config overrides.
- Keep manual path overrides hidden in the settings card unless an installation exists but fails to run.

## 0.2.1-r.2

- Add plugin icon `icon.svg` and expose it via `package.json` `icon` and `./icon` export.

## 0.2.1-r.1

Initial release.

- `@` picker with three sections: group chats, people (directory + existing DMs), and cloud documents.
- Trailing pasted-link unfurling into titled reference chips, undo-safe and CAS-guarded by `draftRev`.
- Host `/dsh-lark-mention-api/*` bridge with cached rosters and settings status card.
- English and Chinese UI copy following the active DSH locale.
