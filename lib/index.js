/**
 * Host half of @dsh-external/dsh-lark-mention.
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
import { existsSync, readdirSync, statSync } from 'node:fs'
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

/** Message text for any thrown value, without assuming an Error. */
function messageOf(cause) {
  if (cause instanceof Error) return cause.message
  if (cause !== null && typeof cause === 'object' && typeof cause.message === 'string') return cause.message
  return String(cause)
}

/** True when a path exists as a file. */
function isFile(path) {
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

/** Node installations this machine may have, newest version first. */
function nodeHomes() {
  const home = homedir()
  const homes = []
  for (const base of [join(home, '.local/share/fnm/node-versions'), join(home, '.nvm/versions/node')]) {
    try {
      for (const version of readdirSync(base).sort().reverse()) {
        homes.push(join(base, version, 'installation'), join(base, version))
      }
    } catch {
      // That version manager is absent; the other one or PATH carries it.
    }
  }
  return homes
}

/** The node binary beside a given installation, when it has one. */
function nodeOf(home) {
  for (const candidate of [join(home, 'bin/node'), join(home, 'installation/bin/node')]) {
    if (isFile(candidate)) return candidate
  }
  return undefined
}

/**
 * Resolve how to start lark-cli: a node binary plus its JS entry, or a bare
 * executable when the user pointed DSH_LARK_CLI at one.
 * @returns {{ node: string, entry: string } | { bin: string }}
 */
function resolveCli() {
  const override = process.env.DSH_LARK_CLI
  if (typeof override === 'string' && override !== '') return { bin: override }

  for (const home of nodeHomes()) {
    const node = nodeOf(home)
    if (node === undefined) continue
    for (const entry of [join(home, CLI_ENTRY), join(home, 'installation', CLI_ENTRY)]) {
      if (isFile(entry)) return { node, entry }
    }
  }

  for (const node of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    if (isFile(node)) {
      const entry = join(dirname(dirname(node)), CLI_ENTRY)
      if (isFile(entry)) return { node, entry }
    }
  }

  for (const dir of String(process.env.PATH ?? '').split(':')) {
    if (dir === '') continue
    const bin = join(dir, 'lark-cli')
    if (isFile(bin)) return { bin }
  }

  throw new Error('lark-cli not found — install it (npx skills add larksuite/cli -g -y) or set DSH_LARK_CLI')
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

/** One bounded CLI invocation; argv is passed as an array, never a shell string. */
async function run(args) {
  const resolved = resolveCli()
  const program = resolved.bin ?? resolved.node
  const argv = resolved.bin === undefined ? [resolved.entry, ...args] : args
  const path = resolved.node === undefined ? process.env.PATH : `${dirname(resolved.node)}:${process.env.PATH ?? ''}`
  try {
    const { stdout } = await execFileAsync(program, argv, {
      cwd: homedir(),
      timeout: CLI_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      env: { ...process.env, PATH: path ?? '' },
    })
    return parseJsonOutput(stdout)
  } catch (error) {
    const stderr = String(error?.stderr ?? '').trim().split('\n').filter(Boolean).at(-1) ?? ''
    throw new Error(`lark-cli ${args.slice(0, 2).join(' ')} failed${stderr === '' ? '' : `: ${stderr}`}`)
  }
}

/**
 * Run lark-cli for its plain-text output (version banners, help).
 * @param args - argv after the binary.
 * @returns stdout, trimmed.
 */
async function runText(args) {
  const resolved = resolveCli()
  const program = resolved.bin ?? resolved.node
  const argv = resolved.bin === undefined ? [resolved.entry, ...args] : args
  const path = resolved.node === undefined ? process.env.PATH : `${dirname(resolved.node)}:${process.env.PATH ?? ''}`
  const { stdout } = await execFileAsync(program, argv, {
    cwd: homedir(),
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT_BYTES,
    env: { ...process.env, PATH: path ?? '' },
  })
  return String(stdout ?? '').trim()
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
 * Whether lark-cli can serve this plugin: installed, configured, and holding a
 * usable user identity. `needs_refresh` still counts as ready — the CLI refreshes
 * the token on its own.
 * @returns the status envelope the settings page and the picker both read.
 */
async function probeStatus() {
  const skills = skillsInstalled()
  let version = ''
  try {
    version = (await runText(['--version'])).split('\n').find((line) => line.trim() !== '')?.trim() ?? ''
  } catch {
    return { installed: false, ready: false, problem: 'missing', version: '', identity: null, skills }
  }
  try {
    await runText(['config', 'show'])
  } catch {
    return { installed: true, ready: false, problem: 'config', version, identity: null, skills }
  }
  try {
    const payload = await run(['whoami'])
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
    }
  } catch (error) {
    return { installed: true, ready: false, problem: 'auth', version, identity: null, skills, message: messageOf(error) }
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

export function apply(ctx) {
  const chatCache = timedCache(CHAT_TTL_MS, 1)
  const dmCache = timedCache(CHAT_TTL_MS, 1)
  const docCache = timedCache(DOC_TTL_MS, 64)
  const inspectCache = timedCache(INSPECT_TTL_MS, INSPECT_LIMIT)
  const contactCache = timedCache(CONTACT_TTL_MS, 64)
  const statusCache = timedCache(STATUS_TTL_MS, 1)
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
      const payload = await run(['im', '+chat-list', '--types=group', '--page-size', '100', '--page-all'])
      const rows = payload?.data?.chats ?? []
      return rows.map(toChat).filter((chat) => typeof chat.id === 'string' && chat.id !== '')
    })
  }

  /** Full p2p roster, cached: each row carries the counterpart open_id. */
  async function listDms() {
    return dmCache.get('all', async () => {
      const payload = await run(['im', '+chat-list', '--types=p2p', '--page-size', '100', '--page-all'])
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
      const payload = await run(['contact', '+search-user', '--query', needle, '--page-size', String(MAX_PEOPLE_ROWS)])
      const rows = payload?.data?.users ?? []
      return rows.map(toContact).filter((contact) => typeof contact.id === 'string' && contact.id !== '')
    })
  }

  async function searchDocs(query) {
    const needle = query.trim()
    if (needle === '') return []
    return docCache.get(needle.toLowerCase(), async () => {
      const payload = await run(['docs', '+search', '--query', needle, '--page-size', '10'])
      const rows = payload?.data?.results ?? []
      return rows
        .map(toDoc)
        .filter((doc) => typeof doc.token === 'string' && doc.title !== '')
        .slice(0, MAX_DOC_ROWS)
    })
  }

  async function inspectDoc(url) {
    return inspectCache.get(url, async () => {
      const payload = await run(['drive', '+inspect', '--url', url])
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
      return { status: await statusCache.get(refresh ? `refresh-${Date.now()}` : 'all', probeStatus) }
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
export const _internals = { cleanTitle, filterRows, toChat, toDm, toContact, toDoc, resolveCli, parseJsonOutput }
