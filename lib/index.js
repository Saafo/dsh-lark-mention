/**
 * Host half of @saafo/dsh-lark-mention.
 *
 * Owns everything the browser half cannot do itself: locating the `lark-cli`
 * entry point and running it behind read-only routes:
 *
 *   GET  /dsh-lark-mention-api/chats?q=      group chats (cached roster, filtered here)
 *   GET  /dsh-lark-mention-api/people?q=     one merged people roster: directory search plus
 *                                    existing p2p chats, each row naming the DM chat id
 *   GET  /dsh-lark-mention-api/docs?q=       document search (lark-cli docs +search)
 *   GET  /dsh-lark-mention-api/inspect?url=  one document's type, title and token
 *   GET  /dsh-lark-mention-api/status        lark-cli availability and identity
 *   GET/POST /dsh-lark-mention-api/log       client diagnostics (ring buffer)
 *
 * Group and p2p rosters are a few hundred rows and expensive to page through,
 * so they are cached and filtered in memory: the '@' menu queries them on every
 * keystroke and must not spawn a process per key. Contact and document search
 * are genuine server-side searches, cached by query.
 *
 * Process model: the GUI app inherits a Finder PATH, which has neither `node`
 * nor the fnm shim directory, so `lark-cli` (a `#!/usr/bin/env node` script) is
 * started as `<node> <…/@larksuite/cli/scripts/run.js> <args>`. Nothing here
 * depends on the harness shell service.
 *
 * lib/ is hand-authored: no build step, no dependencies beyond node: builtins.
 */
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

export const name = 'dsh-lark-mention'
export const inject = ['webServer']

const execFileAsync = promisify(execFile)

const API = '/dsh-lark-mention-api'
const CLI_TIMEOUT_MS = 20_000
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const CHAT_TTL_MS = 5 * 60_000
const DOC_TTL_MS = 5 * 60_000
const INSPECT_TTL_MS = 10 * 60_000
const STATUS_TTL_MS = 60_000
const INSPECT_LIMIT = 128
const CONTACT_TTL_MS = 5 * 60_000
const MAX_CHAT_ROWS = 16
const MAX_PEOPLE_ROWS = 10
const MAX_DOC_ROWS = 8
const LOG_LIMIT = 200
const CLI_ENTRY = join('lib', 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js')
/** The same entry, relative to an npm global root. */
const CLI_IN_ROOT = join('@larksuite', 'cli', 'scripts', 'run.js')
/** How long one `--version` probe may take before a candidate counts as broken. */
const PROBE_TIMEOUT_MS = 8_000
/** Candidates probed in one pass; a node version manager can hold many installs. */
const MAX_CANDIDATES = 24
/** How long a failed resolution is reused before probing again. */
const NEGATIVE_TTL_MS = 30_000
/** Home-relative siblings of a global install, newest version first. */
const VERSION_DIRS = [
  join('.local', 'nodejs'),
  join('.local', 'share', 'fnm', 'node-versions'),
  join('.fnm', 'node-versions'),
  join('.nvm', 'versions', 'node'),
  join('.asdf', 'installs', 'nodejs'),
  join('.local', 'share', 'mise', 'installs', 'node'),
]
/** Fixed prefix guesses: Homebrew, Linuxbrew, and the system locations. */
const SYSTEM_PREFIXES = ['/opt/homebrew', '/usr/local', '/home/linuxbrew/.linuxbrew', '/usr']

/** Message text for any thrown value, without assuming an Error. */
function messageOf(cause) {
  if (cause instanceof Error) return cause.message
  if (cause !== null && typeof cause === 'object' && typeof cause.message === 'string') return cause.message
  return String(cause)
}

/** True when a path exists as a regular file. */
function isFile(path) {
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

/** True when a path exists as a directory. */
function isDir(path) {
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Real path when it resolves, the input otherwise (a dangling link stays visible). */
function realOf(path) {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** Names inside a version-manager directory, newest first; empty when absent. */
function listDirs(base) {
  try {
    return readdirSync(base)
      .filter((name) => !name.startsWith('.'))
      .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))
  } catch {
    return []
  }
}

/** Node installation prefixes under the home directory, newest first. */
function homePrefixes(home) {
  const prefixes = []
  for (const relative of VERSION_DIRS) {
    const base = join(home, relative)
    for (const name of listDirs(base)) prefixes.push(join(base, name, 'installation'), join(base, name))
  }
  for (const relative of ['.npm-global', '.local', join('.local', 'share'), join('.local', 'npm'), '.volta', '']) {
    prefixes.push(join(home, relative))
  }
  return prefixes
}

/**
 * Candidate list in priority order: explicit overrides first, then every PATH
 * entry, then prefix guesses. Nothing is executed here — existence checks only.
 * @param options - injectable env/home/platform for tests.
 * @returns `{ path, via, explicit }` rows, deduplicated and capped.
 */
function buildCandidates(options = {}) {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const platform = options.platform ?? process.platform
  const systemPrefixes = options.systemPrefixes ?? SYSTEM_PREFIXES
  const config = options.config ?? {}
  const separator = platform === 'win32' ? ';' : ':'
  const dirs = String(env.PATH ?? '').split(separator).filter((dir) => dir !== '')

  const rows = []
  const seen = new Set()
  const push = (path, via, explicit = false) => {
    if (typeof path !== 'string' || path === '' || seen.has(path)) return
    seen.add(path)
    rows.push({ path, via, explicit })
  }

  push(config.larkCli, 'config', true)
  push(env.DSH_LARK_CLI, 'env', true)

  for (const dir of dirs) push(join(dir, 'lark-cli'), 'path')
  for (const dir of dirs) {
    // `<prefix>/bin` on PATH is the usual global-install shape.
    if (dirname(dir) !== dir) push(join(dirname(dir), CLI_ENTRY), 'prefix')
    push(join(dir, CLI_ENTRY), 'prefix')
  }
  for (const prefix of [...homePrefixes(home), ...systemPrefixes]) push(join(prefix, CLI_ENTRY), 'prefix')

  // Explicit overrides and PATH rows keep their priority; the prefix tail is capped.
  const head = rows.filter((row) => row.explicit || row.via === 'path')
  const tail = rows.filter((row) => !row.explicit && row.via !== 'path')
  return [...head, ...tail.slice(0, Math.max(0, MAX_CANDIDATES - head.length))]
}

/**
 * Runnable forms of one candidate. A symlink is resolved first, so a shim in
 * `<prefix>/bin` yields the package entry beside it; a bare executable is only
 * ever returned for an explicit override, because `lark-cli` is a
 * `#!/usr/bin/env node` script that fails when PATH carries no node.
 * @param candidate - one row from {@link buildCandidates}.
 * @returns `{ kind: 'entry', entry }` or `{ kind: 'bin', bin }` rows.
 */
function expandCandidate(candidate) {
  const forms = []
  const push = (form) => {
    const key = form.entry ?? form.bin
    if (!forms.some((existing) => (existing.entry ?? existing.bin) === key)) forms.push(form)
  }
  if (!existsSync(candidate.path)) return forms

  const real = realOf(candidate.path)
  if (isFile(real)) {
    if (real.endsWith('.js')) push({ kind: 'entry', entry: real })
    const beside = join(dirname(dirname(real)), CLI_ENTRY)
    if (isFile(beside)) push({ kind: 'entry', entry: realOf(beside) })
    if (candidate.explicit === true) push({ kind: 'bin', bin: real })
    return forms
  }
  if (isDir(real)) {
    for (const guess of [join(real, CLI_ENTRY), join(real, 'scripts', 'run.js')]) {
      if (isFile(guess)) push({ kind: 'entry', entry: realOf(guess) })
    }
  }
  return forms
}

/** Run one candidate with `--version`; the host's own node starts JS entries. */
async function probeEntry(form, nodePath) {
  const program = form.kind === 'bin' ? form.bin : nodePath
  const argv = form.kind === 'bin' ? ['--version'] : [form.entry, '--version']
  try {
    const { stdout } = await execFileAsync(program, argv, {
      cwd: homedir(),
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: 256 * 1024,
      env: process.env,
    })
    const version = String(stdout ?? '')
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '') ?? ''
    if (version === '') return { ok: false, reason: 'no version output' }
    return { ok: true, version }
  } catch (error) {
    const last = String(error?.stderr ?? '').trim().split('\n').filter(Boolean).at(-1)
    return { ok: false, reason: (last ?? messageOf(error)).slice(0, 200) }
  }
}

/**
 * Locate lark-cli once, lazily, and remember the answer.
 *
 * The cached entry is re-checked with a cheap `existsSync` on every use, so an
 * upgrade that moves the install (a new node version, a different prefix) is
 * picked up instead of staying broken. `force` re-probes immediately.
 * @param options - injectable env/home/platform/probe for tests.
 * @returns `{ resolve }` where resolve answers `{ ok, entry, via, node, version, tried }`.
 */
function createResolver(options = {}) {
  const probe = options.probe ?? probeEntry
  const config = options.config ?? {}
  const execPath = options.execPath ?? process.execPath
  const nodePath = typeof config.nodePath === 'string' && isFile(config.nodePath) ? config.nodePath : execPath

  let resolved = null
  let failure = null
  let inflight = null
  let npmRootValue

  /** `npm root -g` through a node that exists, never through PATH's npm. */
  async function npmRoot() {
    if (npmRootValue !== undefined) return npmRootValue
    const prefixes = [...homePrefixes(options.home ?? homedir()), ...(options.systemPrefixes ?? SYSTEM_PREFIXES)]
    for (const prefix of prefixes) {
      const cli = join(prefix, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
      if (!isFile(cli)) continue
      try {
        const { stdout } = await execFileAsync(nodePath, [cli, 'root', '-g'], {
          cwd: homedir(),
          timeout: PROBE_TIMEOUT_MS,
          maxBuffer: 256 * 1024,
          env: process.env,
        })
        const root = String(stdout ?? '').trim().split('\n').filter((line) => line !== '').at(-1) ?? ''
        if (root !== '') {
          npmRootValue = root
          return root
        }
      } catch {
        // That npm is unusable; the next prefix may carry one.
      }
    }
    npmRootValue = null
    return null
  }

  /** Probe every candidate until one answers, then the npm root as a last resort. */
  async function attemptAll() {
    const tried = []
    let existed = false

    for (const candidate of buildCandidates({ ...options, config })) {
      const present = existsSync(candidate.path)
      if (present) existed = true
      const forms = expandCandidate(candidate)
      if (forms.length === 0) {
        tried.push({ candidate: candidate.path, via: candidate.via, ok: false, reason: present ? 'no run.js beside it' : 'not found' })
        continue
      }
      for (const form of forms) {
        const result = await probe(form, nodePath)
        tried.push({
          candidate: candidate.path,
          via: candidate.via,
          ok: result.ok === true,
          entry: form.entry ?? form.bin,
          ...(result.ok === true ? {} : { reason: result.reason }),
        })
        if (result.ok === true) {
          return { ok: true, entry: form.entry, bin: form.bin, node: nodePath, via: candidate.via, version: result.version, tried }
        }
      }
    }

    const root = await npmRoot()
    if (root !== null) {
      const entry = join(root, CLI_IN_ROOT)
      const present = isFile(entry)
      if (present) existed = true
      if (present) {
        const result = await probe({ kind: 'entry', entry }, nodePath)
        tried.push({ candidate: `npm root -g (${root})`, via: 'npm-root', ok: result.ok === true, entry, ...(result.ok === true ? {} : { reason: result.reason }) })
        if (result.ok === true) {
          return { ok: true, entry, node: nodePath, via: 'npm-root', version: result.version, tried }
        }
      } else {
        tried.push({ candidate: `npm root -g (${root})`, via: 'npm-root', ok: false, reason: 'package missing under that root' })
      }
    }

    return {
      ok: false,
      exists: existed,
      tried,
      message: existed
        ? 'lark-cli is installed but none of its entries could run; set larkCli in the plugin config or DSH_LARK_CLI'
        : 'lark-cli not found; install it (npx @larksuite/cli@latest install) or set larkCli / DSH_LARK_CLI',
    }
  }

  async function resolve(request = {}) {
    const force = request.force === true
    if (force) {
      resolved = null
      failure = null
    }
    if (resolved !== null && isFile(resolved.entry ?? resolved.bin)) return resolved
    // The install moved (upgrade, uninstall, new node version): probe again.
    if (resolved !== null) resolved = null
    if (!force && failure !== null && Date.now() - failure.at < NEGATIVE_TTL_MS) return failure
    if (inflight !== null) return inflight
    inflight = attemptAll()
      .then((result) => {
        if (result.ok === true) {
          resolved = result
          failure = null
        } else {
          failure = { ...result, at: Date.now() }
        }
        return result
      })
      .finally(() => {
        inflight = null
      })
    return inflight
  }

  return { resolve, nodePath }
}

/** Accept a prefix, a `run.js` path, or an executable, and expand a leading `~`. */
function expandHome(value) {
  if (value === '~') return homedir()
  if (value.startsWith('~/')) return join(homedir(), value.slice(2))
  return value
}

/**
 * Normalize the plugin config. The plugin exports no Schemastery `Config`, so
 * cordis passes the row's `config` through untouched; unknown keys are kept as
 * a diagnostic instead of failing activation.
 * @param raw - the row config from `cordis.patch.yml`.
 */
function normalizeConfig(raw) {
  const config = { unknown: [] }
  if (raw === null || typeof raw !== 'object') return config
  for (const key of Object.keys(raw)) {
    if (key !== 'larkCli' && key !== 'nodePath') config.unknown.push(key)
  }
  for (const key of ['larkCli', 'nodePath']) {
    const value = raw[key]
    if (typeof value === 'string' && value.trim() !== '') config[key] = expandHome(value.trim())
  }
  return config
}

/**
 * The CLI seam every route uses: resolve once, then run with the host's node.
 * @param options - `config` plus injectable env/home/platform for tests.
 */
function createCli(options = {}) {
  const settings = normalizeConfig(options.config)
  const resolver = createResolver({ ...options, config: settings })

  async function exec(args, request = {}) {
    let result = await resolver.resolve({ force: request.force === true })
    if (result.ok !== true) throw new Error(result.message)
    for (let pass = 0; pass < 2; pass += 1) {
      const program = result.bin ?? result.node
      const argv = result.bin === undefined ? [result.entry, ...args] : args
      try {
        const { stdout } = await execFileAsync(program, argv, {
          cwd: homedir(),
          timeout: request.timeoutMs ?? CLI_TIMEOUT_MS,
          maxBuffer: MAX_OUTPUT_BYTES,
          env: process.env,
        })
        return String(stdout ?? '')
      } catch (error) {
        // The binary vanished between resolution and spawn: re-resolve once.
        if (pass === 0 && error?.code === 'ENOENT') {
          result = await resolver.resolve({ force: true })
          if (result.ok !== true) throw new Error(result.message)
          continue
        }
        throw error
      }
    }
    throw new Error('lark-cli could not be started')
  }

  return {
    settings,
    resolve: (request) => resolver.resolve(request),
    exec,
    async run(args) {
      try {
        return parseJsonOutput(await exec(args))
      } catch (error) {
        const last = String(error?.stderr ?? '').trim().split('\n').filter(Boolean).at(-1)
        throw new Error(`lark-cli ${args.slice(0, 2).join(' ')} failed${last === undefined ? '' : `: ${last}`}`)
      }
    },
    async runText(args) {
      return (await exec(args)).trim()
    },
  }
}

/** lark-cli prints progress lines before the JSON body; keep only the object. */
function parseJsonOutput(stdout) {
  const text = String(stdout ?? '')
  const start = text.indexOf('{')
  if (start < 0) throw new Error('lark-cli produced no JSON')
  return JSON.parse(text.slice(start))
}

/** Strip the <h>…</h> highlight markup and entities lark-cli embeds in titles. */
function cleanTitle(raw) {
  return String(raw ?? '')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll(/<[^>]{1,16}>/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim()
}

/** Whether the lark-* Agent Skills are present in either skills home. */
function skillsInstalled() {
  for (const dir of [join(homedir(), '.claude/skills'), join(homedir(), '.agents/skills')]) {
    try {
      if (readdirSync(dir).some((name) => name.startsWith('lark-'))) return true
    } catch {
      // Missing directory: the other home may still carry them.
    }
  }
  return false
}

/**
 * Whether lark-cli can serve this plugin: resolvable, configured, and holding a
 * usable user identity. `needs_refresh` still counts as ready — the CLI
 * refreshes the token on its own.
 * @param cli - the resolver-backed CLI seam.
 * @param refresh - re-probe instead of reusing the cached resolution.
 * @returns the status envelope the settings page and the picker both read.
 */
async function probeStatus(cli, refresh = false) {
  const skills = skillsInstalled()
  const configWarning =
    Array.isArray(cli.settings.unknown) && cli.settings.unknown.length > 0
      ? `unknown config keys: ${cli.settings.unknown.join(', ')}`
      : undefined
  const resolution = await cli.resolve({ force: refresh === true })
  const tried = Array.isArray(resolution.tried) ? resolution.tried.slice(-16) : []

  if (resolution.ok !== true) {
    return {
      installed: resolution.exists === true,
      ready: false,
      problem: resolution.exists === true ? 'unrunnable' : 'missing',
      version: '',
      identity: null,
      skills,
      resolved: null,
      tried,
      message: resolution.message,
      configWarning,
    }
  }

  const resolved = {
    entry: resolution.entry ?? resolution.bin,
    via: resolution.via,
    node: resolution.node,
  }
  const version = typeof resolution.version === 'string' ? resolution.version : ''

  try {
    await cli.runText(['config', 'show'])
  } catch {
    return { installed: true, ready: false, problem: 'config', version, identity: null, skills, resolved, tried, configWarning }
  }

  try {
    const payload = await cli.run(['whoami'])
    const identity = {
      kind: typeof payload?.identity === 'string' ? payload.identity : '',
      user: typeof payload?.onBehalfOf?.userName === 'string' ? payload.onBehalfOf.userName : '',
      available: payload?.available !== false,
      tokenStatus: typeof payload?.tokenStatus === 'string' ? payload.tokenStatus : '',
    }
    return {
      installed: true,
      ready: identity.available,
      problem: identity.available ? '' : 'auth',
      version,
      identity,
      skills,
      resolved,
      tried,
      configWarning,
    }
  } catch (error) {
    return {
      installed: true,
      ready: false,
      problem: 'auth',
      version,
      identity: null,
      skills,
      resolved,
      tried,
      configWarning,
      message: messageOf(error),
    }
  }
}

/** TTL cache holding one in-flight promise per key. */
function timedCache(ttlMs, limit) {
  const entries = new Map()
  return {
    async get(key, produce) {
      const hit = entries.get(key)
      if (hit !== undefined && hit.pending !== undefined) return hit.pending
      if (hit !== undefined && Date.now() - hit.at < ttlMs) return hit.value
      const pending = Promise.resolve()
        .then(produce)
        .then((value) => {
          entries.set(key, { at: Date.now(), value })
          while (entries.size > limit) entries.delete(entries.keys().next().value)
          return value
        })
        .catch((error) => {
          entries.delete(key)
          throw error
        })
      entries.set(key, { at: Date.now(), pending })
      return pending
    },
  }
}

/** Lark leaves unnamed chats null; keep the row selectable with a placeholder. */
function chatTitle(name, fallback = '(未命名会话)') {
  return typeof name === 'string' && name.trim() !== '' ? name.trim() : fallback
}

/** Normalize one group row. */
function toChat(row) {
  return {
    id: row.chat_id,
    name: chatTitle(row.name, '(未命名群)'),
    description: typeof row.description === 'string' ? row.description : '',
    mode: row.chat_mode === 'topic' ? 'topic' : 'group',
  }
}

/** Normalize one p2p row: the counterpart open_id rides along for later reads. */
function toDm(row) {
  return {
    id: row.chat_id,
    name: chatTitle(row.name, '(私聊)'),
    target: typeof row.p2p_target_id === 'string' ? row.p2p_target_id : '',
  }
}

/** Normalize one directory user; `dm` is the existing p2p chat id when there is one. */
function toContact(row) {
  return {
    id: row.open_id,
    name: chatTitle(row.localized_name ?? row.name, '(未命名联系人)'),
    department: typeof row.department === 'string' ? row.department : '',
    dm: typeof row.p2p_chat_id === 'string' ? row.p2p_chat_id : '',
  }
}

/** Normalize one search result row from `docs +search`. */
function toDoc(row) {
  const meta = row?.result_meta ?? {}
  return {
    token: meta.token,
    title: cleanTitle(row?.title_highlighted ?? meta.title ?? ''),
    url: meta.url,
    type: String(meta.doc_types ?? row?.entity_type ?? '').toLowerCase(),
  }
}

/** Case-insensitive substring filter over a name and one extra field. */
function filterRows(rows, query, limit, extra = () => '') {
  const needle = query.trim().toLowerCase()
  if (needle === '') return rows.slice(0, limit)
  return rows
    .filter((row) => row.name.toLowerCase().includes(needle) || extra(row).toLowerCase().includes(needle))
    .slice(0, limit)
}

/** Reject cross-origin browser requests when both Origin and Host are present. */
function isSameOrigin(req) {
  const origin = req.headers?.origin
  const host = req.headers?.host
  if (typeof origin !== 'string' || origin === '' || typeof host !== 'string' || host === '') return true
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase()
  } catch {
    return false
  }
}

/** Read one small JSON body; the composer's diagnostics stay tiny. */
function readJsonBody(req, limit = 8 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('body must be JSON'))
      }
    })
    req.on('error', reject)
  })
}

export function apply(ctx, config) {
  const cli = createCli({ config })
  const chatCache = timedCache(CHAT_TTL_MS, 1)
  const dmCache = timedCache(CHAT_TTL_MS, 1)
  const docCache = timedCache(DOC_TTL_MS, 64)
  const inspectCache = timedCache(INSPECT_TTL_MS, INSPECT_LIMIT)
  const contactCache = timedCache(CONTACT_TTL_MS, 64)
  let statusCache = timedCache(STATUS_TTL_MS, 1)
  /** Client diagnostics, newest last; read through GET /log. */
  const events = []

  /** Record one diagnostic line, keeping the ring bounded. */
  function record(entry) {
    events.push({ at: new Date().toISOString(), ...entry })
    while (events.length > LOG_LIMIT) events.shift()
  }

  /** Full group roster, cached. */
  async function listChats() {
    return chatCache.get('all', async () => {
      const payload = await cli.run(['im', '+chat-list', '--types=group', '--page-size', '100', '--page-all'])
      const rows = payload?.data?.chats ?? []
      return rows.map(toChat).filter((chat) => typeof chat.id === 'string' && chat.id !== '')
    })
  }

  /** Full p2p roster, cached: each row carries the counterpart open_id. */
  async function listDms() {
    return dmCache.get('all', async () => {
      const payload = await cli.run(['im', '+chat-list', '--types=p2p', '--page-size', '100', '--page-all'])
      const rows = payload?.data?.chats ?? []
      return rows.map(toDm).filter((dm) => typeof dm.id === 'string' && dm.id !== '')
    })
  }

  /**
   * One people roster for the menu: directory hits first (they carry the
   * department), then existing p2p chats so a person can be found without
   * typing a name. Every row names the DM chat id when one exists, which is
   * what makes one row serve both "who is this" and "what did we talk about".
   */
  async function listPeople(query) {
    const needle = query.trim()
    const [dms, contacts] = await Promise.all([
      listDms().catch(() => []),
      needle === '' ? Promise.resolve([]) : searchContacts(needle).catch(() => []),
    ])
    const seen = new Set()
    const people = []
    const push = (person) => {
      const key = person.id !== '' ? person.id : person.dm
      if (key === '' || seen.has(key)) return
      seen.add(key)
      people.push(person)
    }
    for (const contact of contacts) push(contact)
    for (const dm of dms) {
      if (needle !== '' && !dm.name.toLowerCase().includes(needle.toLowerCase())) continue
      push({ id: dm.target !== '' ? dm.target : dm.id, name: dm.name, department: '', dm: dm.id })
    }
    return people.slice(0, MAX_PEOPLE_ROWS)
  }

  async function searchContacts(query) {
    const needle = query.trim()
    if (needle === '') return []
    return contactCache.get(needle.toLowerCase(), async () => {
      const payload = await cli.run(['contact', '+search-user', '--query', needle, '--page-size', String(MAX_PEOPLE_ROWS)])
      const rows = payload?.data?.users ?? []
      return rows.map(toContact).filter((contact) => typeof contact.id === 'string' && contact.id !== '')
    })
  }

  async function searchDocs(query) {
    const needle = query.trim()
    if (needle === '') return []
    return docCache.get(needle.toLowerCase(), async () => {
      const payload = await cli.run(['docs', '+search', '--query', needle, '--page-size', '10'])
      const rows = payload?.data?.results ?? []
      return rows
        .map(toDoc)
        .filter((doc) => typeof doc.token === 'string' && doc.title !== '')
        .slice(0, MAX_DOC_ROWS)
    })
  }

  async function inspectDoc(url) {
    return inspectCache.get(url, async () => {
      const payload = await cli.run(['drive', '+inspect', '--url', url])
      const data = payload?.data ?? {}
      if (typeof data.token !== 'string' || data.token === '') throw new Error('lark-cli returned no token')
      const title = cleanTitle(data.title ?? '')
      if (title === '') throw new Error('lark-cli returned no title')
      return {
        token: data.token,
        title,
        url: typeof data.url === 'string' ? data.url : url,
        type: String(data.type ?? '').toLowerCase(),
      }
    })
  }

  /** Send one JSON envelope; the handler owns the whole response. */
  function send(res, status, payload) {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify(payload))
  }

  /**
   * Register one exact path with method-specific handlers.
   * @param suffix - path suffix under {@link API}.
   * @param handlers - method -> handler returning the JSON payload.
   */
  function route(suffix, handlers) {
    const path = `${API}${suffix}`
    ctx.effect(
      () =>
        ctx.webServer.register({
          kind: 'exact',
          path,
          handler: (req, res) => {
            if (!isSameOrigin(req)) {
              send(res, 403, { ok: false, message: 'cross-origin request refused' })
              return
            }
            const handle = handlers[req.method]
            if (handle === undefined) {
              res.statusCode = 405
              res.setHeader('allow', Object.keys(handlers).join(', '))
              res.end()
              return
            }
            void (async () => {
              try {
                const url = new URL(req.url ?? path, 'http://127.0.0.1')
                send(res, 200, { ok: true, ...(await handle(url, req)) })
              } catch (error) {
                record({ route: suffix, method: req.method, error: messageOf(error) })
                console.warn(`[dsh-lark-mention] ${path} failed: ${messageOf(error)}`)
                send(res, 200, { ok: false, message: messageOf(error) })
              }
            })()
          },
        }),
      `dsh-lark-mention: ${path}`,
    )
  }

  route('/chats', {
    GET: async (url) => {
      const chats = await listChats()
      return { chats: filterRows(chats, url.searchParams.get('q') ?? '', MAX_CHAT_ROWS, (chat) => chat.description) }
    },
  })

  route('/people', {
    GET: async (url) => ({ people: await listPeople(url.searchParams.get('q') ?? '') }),
  })

  route('/docs', {
    GET: async (url) => ({ docs: await searchDocs(url.searchParams.get('q') ?? '') }),
  })

  route('/status', {
    GET: async (url) => {
      const refresh = url.searchParams.get('refresh') === '1'
      // A late probe can only populate the old cache, never overwrite a recheck.
      if (refresh) statusCache = timedCache(STATUS_TTL_MS, 1)
      return { status: await statusCache.get('all', () => probeStatus(cli, refresh)) }
    },
  })

  route('/inspect', {
    GET: async (url) => {
      const target = url.searchParams.get('url') ?? ''
      if (!/^https?:\/\//.test(target)) throw new Error('url must be an http(s) link')
      return { doc: await inspectDoc(target) }
    },
  })

  route('/log', {
    GET: () => ({ events }),
    POST: async (_url, req) => {
      const body = await readJsonBody(req)
      record({ client: body })
      return { events: events.length }
    },
  })
}

/** Pure helpers, exported for the smoke test only. */
export const _internals = {
  cleanTitle,
  filterRows,
  toChat,
  toDm,
  toContact,
  toDoc,
  parseJsonOutput,
  buildCandidates,
  expandCandidate,
  normalizeConfig,
  createResolver,
  createCli,
  probeStatus,
}
