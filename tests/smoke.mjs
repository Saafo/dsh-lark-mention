/**
 * Smoke test: the host's pure helpers plus a live read-only run of its routes,
 * then the browser bundle against a fake cordis context. Set
 * DSH_LARK_LIVE=1 to also exercise the real lark-cli routes.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = new URL('..', import.meta.url).pathname
// Offline by default: the live half shells out to lark-cli. Enable with DSH_LARK_LIVE=1.
const LIVE = process.env.DSH_LARK_LIVE === '1'
// Live inspection needs a real document; export DSH_LARK_TEST_DOC_URL to run it.
const DOC_URL = process.env.DSH_LARK_TEST_DOC_URL ?? ''

/** A realistic 27-character Lark token; the recognizer requires this length. */
/** A 27-character token shaped like a real one, built from a number. */
const fakeToken = (n) => `FAKETOKEN${String(n).padStart(4, '0')}`.padEnd(27, '0')
const TOKEN = fakeToken(0)
const TOKEN_B = 'Abcdefghijklmnopqrstuvwxyz1'
const URL_A = `https://example.feishu.cn/docx/${TOKEN}`
const URL_B = `https://example.feishu.cn/docx/${TOKEN_B}`

/** Answer each route's request once the handler calls end. */
function callRoute(route, url, method = 'GET') {
  return new Promise((resolve) => {
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(name, value) {
        this.headers[name] = value
      },
      end(body) {
        resolve({ status: this.statusCode, body: JSON.parse(body) })
      },
    }
    route.handler({ method, url, on() {}, destroy() {} }, res)
  })
}

async function testHost() {
  const mod = await import(pathToFileURL(join(root, 'lib/index.js')).href)
  assert.equal(mod.name, 'dsh-lark-mention')
  assert.deepEqual(mod.inject, ['webServer'])

  const { cleanTitle, filterRows, parseJsonOutput, toChat, toContact, toDm, toDoc, resolveCli } = mod._internals
  assert.equal(cleanTitle('星海平台&amp;设备<h>周报</h>'), '星海平台&设备周报')
  assert.equal(parseJsonOutput('Inspecting…\n{"ok":true,"data":{}}').ok, true)
  assert.equal(toChat({ chat_id: 'oc_1', name: '  星海科技 ', description: '', chat_mode: 'topic' }).mode, 'topic')
  assert.equal(toDoc({ title_highlighted: 'a<h>b</h>', result_meta: { token: 't', url: 'u', doc_types: 'DOCX' } }).title, 'ab')
  assert.equal(toDm({ chat_id: 'oc_dm', name: '林知远', p2p_target_id: 'ou_1' }).target, 'ou_1')
  assert.equal(toContact({ open_id: 'ou_1', localized_name: '陈一鸣', department: '平台组', p2p_chat_id: 'oc_dm' }).dm, 'oc_dm')
  assert.deepEqual(
    filterRows([{ name: '星海科技', description: '' }, { name: '值班机器人', description: '日报' }], '日报', 5, (c) => c.description).map((c) => c.name),
    ['值班机器人'],
  )
  if (LIVE) {
    const cli = resolveCli()
    assert.ok(cli.node !== undefined || cli.bin !== undefined, 'lark-cli entry resolved without PATH')
  }

  if (!LIVE) {
    console.log('dsh-lark-mention smoke: live routes skipped')
    return
  }

  const routes = new Map()
  mod.apply({
    effect(fn) {
      fn()
      return () => {}
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => {}
      },
    },
  })
  assert.deepEqual([...routes.keys()].sort(), [
    '/dsh-lark-mention-api/chats',
    '/dsh-lark-mention-api/docs',
    '/dsh-lark-mention-api/inspect',
    '/dsh-lark-mention-api/log',
    '/dsh-lark-mention-api/people',
    '/dsh-lark-mention-api/status',
  ])

  const chats = await callRoute(routes.get('/dsh-lark-mention-api/chats'), '/dsh-lark-mention-api/chats?q=')
  assert.equal(chats.body.ok, true, `chats route: ${chats.body.message ?? ''}`)
  assert.ok(chats.body.chats.length > 0, 'group roster is not empty')

  const people = await callRoute(routes.get('/dsh-lark-mention-api/people'), '/dsh-lark-mention-api/people?q=')
  assert.equal(people.body.ok, true, `people route: ${people.body.message ?? ''}`)
  assert.ok(people.body.people.length > 0, 'recent p2p roster is not empty')
  assert.ok(people.body.people.every((person) => typeof person.dm === 'string' && person.dm !== ''), 'every roster row names its DM chat')

  const named = await callRoute(routes.get('/dsh-lark-mention-api/people'), `/dsh-lark-mention-api/people?q=${encodeURIComponent('a')}`)
  assert.ok(named.body.people.length > 0, 'directory search answers a name')

  const status = await callRoute(routes.get('/dsh-lark-mention-api/status'), '/dsh-lark-mention-api/status')
  assert.equal(status.body.ok, true, `status route: ${status.body.message ?? ''}`)
  assert.equal(status.body.status.installed, true, 'lark-cli is installed on this machine')
  assert.equal(status.body.status.ready, true, 'the CLI holds a usable identity')

  if (DOC_URL !== '') {
    const inspect = await callRoute(
      routes.get('/dsh-lark-mention-api/inspect'),
      `/dsh-lark-mention-api/inspect?url=${encodeURIComponent(DOC_URL)}`,
    )
    assert.equal(inspect.body.ok, true, `inspect route: ${inspect.body.message ?? ''}`)
    assert.ok(inspect.body.doc.title.length > 0, 'document title resolved')
  }

  const rejected = await callRoute(routes.get('/dsh-lark-mention-api/inspect'), '/dsh-lark-mention-api/inspect?url=file%3A%2F%2Fetc')
  assert.equal(rejected.body.ok, false)
}

function loadClient() {
  const code = readFileSync(join(root, 'lib/client.js'), 'utf8')
  let factory = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          assert.equal(entry.id, '@dsh-external/dsh-lark-mention')
          factory = entry.factory
        },
      },
    },
    fetch: (...args) => globalThis.fetch(...args),
  }
  const fn = new Function('window', 'fetch', 'URL', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', code)
  fn(sandbox.window, sandbox.fetch, URL, setTimeout, clearTimeout, setInterval, clearInterval)
  assert.ok(factory !== null, 'bundle registers a factory')
  const reactStub = {
    createElement: () => null,
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
  }
  return factory((name) => {
    if (name === 'react') return reactStub
    throw new Error(`unexpected module request: ${name}`)
  })
}

function testClientHelpers() {
  const client = loadClient()
  const { findLink, toDetect, coveredByChip, isLarkLink, decode } = client._internals

  assert.deepEqual(findLink(`看下 ${URL_A} 这个`), null, '后面还有文字时不处理')
  assert.deepEqual(findLink(`${URL_A} `), { url: URL_A, start: 0, end: URL_A.length })
  assert.deepEqual(findLink(URL_A), { url: URL_A, start: 0, end: URL_A.length })

  // The grammar is self-delimiting and length-checked: a paste against Chinese
  // text ends exactly where the token ends, and a truncated token never matches.
  assert.equal(findLink(`前缀${URL_A}后缀`), null, '后面紧跟文字时不处理')
  assert.equal(findLink('前缀 https://example.feishu.cn/docx/abc123 后缀'), null, 'too short to be a token')

  assert.equal(findLink('https://github.com/a/b'), null, '非飞书链接不处理')
  assert.equal(isLarkLink('https://example.feishu.cn/wiki/abc'), true)
  assert.equal(isLarkLink('https://example.com/docx/abc'), false)

  const occurrences = [{ offset: 0, length: 9 }]
  assert.equal(toDetect(occurrences, 0), 0, 'chip start stays put')
  assert.equal(toDetect(occurrences, 10), 2, 'later offsets subtract the chip text minus its one-char glyph')
  assert.equal(toDetect(occurrences, 4), -1, 'inside a chip is not addressable')
  assert.equal(coveredByChip(occurrences, 0, 9), true)
  assert.equal(coveredByChip(occurrences, 10, 20), false)

  // A chip earlier in the draft must not hide a later plain link.
  const twoLinks = `${URL_A} 中间 ${URL_B}`
  const firstChip = [{ offset: 0, length: URL_A.length }]
  const next = findLink(twoLinks, firstChip)
  assert.equal(next.url, URL_B, '已入 chip 的链接被跳过，继续找下一个')
  assert.equal(findLink(URL_A, firstChip), null)
  assert.equal(decode('nope'), null)
}

async function testClientSurfaces() {
  const client = loadClient()
  const tokens = {
    T1: fakeToken(1),
    T2: fakeToken(2),
    T3: fakeToken(3),
    T4: fakeToken(4),
    T5: fakeToken(5),
    T6: fakeToken(6),
    T7: fakeToken(7),
  }
  const url = (token) => `https://example.feishu.cn/docx/${token}`

  let inspectCalls = 0
  globalThis.fetch = async (target, init) => {
    const href = String(target)
    if (href.includes('/log')) return { ok: true, json: async () => ({ ok: true }) }
    if (href.includes('/inspect')) {
      inspectCalls += 1
      const slow = href.includes(tokens.T3)
      if (slow) await new Promise((resolve) => setTimeout(resolve, 120))
      const token = href.match(/docx%2F([A-Za-z0-9_-]+)/)?.[1] ?? tokens.T1
      return { ok: true, json: async () => ({ ok: true, doc: { token, title: '发布说明', url: url(token), type: 'docx' } }) }
    }
    if (href.includes('/docs')) {
      return { ok: true, json: async () => ({ ok: true, docs: [{ token: tokens.T1, title: '发布说明', url: url(tokens.T1), type: 'docx' }] }) }
    }
    if (href.includes('/people')) {
      return {
        ok: true,
        json: async () => ({ ok: true, people: [{ id: 'ou_1', name: '陈一鸣', department: '平台组', dm: 'oc_dm' }] }),
      }
    }
    return { ok: true, json: async () => ({ ok: true, chats: [{ id: 'oc_1', name: '星海科技', description: '', mode: 'group' }] }) }
  }

  let registered = null
  let inputSnapshot = { draft: '', phase: 'plain', draftRev: 1, occurrences: [] }
  let scan = null
  const inserted = []

  const input = {
    state: {
      getSnapshot: () => inputSnapshot,
      subscribe(fn) {
        scan = fn
        return () => {
          scan = null
        }
      },
    },
    insertReference(reference, span) {
      inserted.push({ reference, span })
      // Mirror what the editor does: the chip replaces the span and its
      // clipboard text stays in the projection.
      const occurrence = { offset: span.start, length: span.end - span.start }
      inputSnapshot = { ...inputSnapshot, occurrences: [...(inputSnapshot.occurrences ?? []), occurrence] }
      return true
    },
  }

  const disposers = []
  const ctx = {
    get: () => undefined,
    effect(fn) {
      const dispose = fn()
      disposers.push(dispose)
      return dispose
    },
    inject(_deps, fn) {
      fn(ctx)
      return () => {}
    },
    inputTriggers: {
      registerSource(source) {
        registered = source
        return () => {}
      },
    },
    uiSession: {
      adapter: {
        current: { getSnapshot: () => ({ key: 's1', ctx: { scoped: true } }) },
      },
    },
    conversation: { input: { for: () => input, shell: () => input } },
    slots: {
      inject: () => () => {},
      register: () => () => {},
    },
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const settle = async () => {
    scan()
    await wait(250)
  }

  client.apply(ctx)
  assert.equal(registered.name, 'lark')
  // The watcher only seeds its baseline on the first observation.
  scan()

  const candidates = await registered.candidates(
    { sessionId: 's1' },
    { query: '星海', signal: new AbortController().signal, position: 'inline', drilled: false },
  )
  assert.deepEqual(candidates.map((c) => c.section), ['飞书群聊', '飞书联系人', '飞书云文档'])
  assert.equal(candidates[1].description, '平台组')

  const picked = registered.onPick({ candidate: candidates[2], session: { sessionId: 's1' }, position: 'inline', via: 'menu', action: 'pick' })
  assert.equal(picked.insert.appearance, 'file')
  assert.equal(await registered.codec.serialize(picked.insert.ref), `@"发布说明" (飞书文档 ${url(tokens.T1)})`)
  assert.equal(await registered.codec.serialize(candidates[1].value), '@陈一鸣 (飞书用户 ou_1，私聊 oc_dm)')

  // A link that ends the draft is rewritten; the span covers the link alone.
  inputSnapshot = { draft: `看下 ${url(tokens.T1)} `, phase: 'plain', draftRev: 7, occurrences: [] }
  await settle()
  assert.equal(inserted.length, 1)
  assert.equal(inserted[0].span.start, 3)
  assert.equal(inserted[0].span.end, 3 + url(tokens.T1).length)

  // A link with text after it is left alone: rewriting it would move the caret.
  inserted.length = 0
  const beforeMid = inspectCalls
  inputSnapshot = { draft: `看下${url(tokens.T2)}然后继续`, phase: 'plain', draftRev: 8, occurrences: [] }
  await settle()
  assert.equal(inserted.length, 0)
  assert.equal(inspectCalls, beforeMid, '链接后面还有文字时不做任何请求')

  // Two pasted links: only the trailing one is resolved.
  inserted.length = 0
  inputSnapshot = {
    draft: `222 ${url(tokens.T5)}\n444 ${url(tokens.T6)}`,
    phase: 'plain',
    draftRev: 9,
    occurrences: [],
  }
  await settle()
  assert.equal(inserted.length, 1, '只处理草稿末尾那条')
  assert.ok(inserted[0].reference.ref.includes(tokens.T6))

  // Undo: a link that was already in the draft (here: the chip the user just
  // reverted) is not treated as a fresh paste.
  inserted.length = 0
  inputSnapshot = { draft: url(tokens.T7), phase: 'plain', draftRev: 10, occurrences: [] }
  await settle()
  assert.equal(inserted.length, 1, '首次粘贴会解析')
  inputSnapshot = { draft: url(tokens.T7), phase: 'plain', draftRev: 11, occurrences: [] }
  await settle()
  assert.equal(inserted.length, 1, '撤销回来的链接不再自动解析')

  // A revision move while the title is being fetched drops the rewrite.
  inserted.length = 0
  inputSnapshot = { draft: `再看 ${url(tokens.T3)}`, phase: 'plain', draftRev: 12, occurrences: [] }
  scan()
  await wait(40)
  inputSnapshot = { ...inputSnapshot, draftRev: 13 }
  await wait(200)
  assert.equal(inserted.length, 0, 'stale revision is refused')

  // A truncated token is not a link at all.
  inserted.length = 0
  const callsBefore = inspectCalls
  inputSnapshot = { draft: 'https://example.feishu.cn/docx/FAKETOKEN 后面还有字', phase: 'plain', draftRev: 14, occurrences: [] }
  await settle()
  assert.equal(inspectCalls, callsBefore, 'a short token never reaches the host')
  assert.equal(inserted.length, 0)

  // A trailing link already inside a chip is never re-resolved.
  inputSnapshot = {
    draft: url(tokens.T4),
    phase: 'plain',
    draftRev: 15,
    occurrences: [{ offset: 0, length: url(tokens.T4).length }],
  }
  await settle()
  assert.equal(inserted.length, 0)

  for (const dispose of disposers) if (typeof dispose === 'function') dispose()
}

async function testEnglishCopy() {
  const client = loadClient()
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ ok: true, chats: [{ id: 'oc_1', name: 'Team', description: '', mode: 'group' }] }),
  })
  let registered = null
  const ctx = {
    get: (name) => (name === 'locale' ? { getSnapshot: () => ({ active: 'en-US' }) } : undefined),
    effect: (fn) => fn(),
    inject: (_deps, fn) => {
      fn(ctx)
      return () => {}
    },
    inputTriggers: {
      registerSource(source) {
        registered = source
        return () => {}
      },
    },
  }
  client.apply(ctx)
  const candidates = await registered.candidates(
    { sessionId: 's1' },
    { query: 'T', signal: new AbortController().signal, position: 'inline', drilled: false },
  )
  assert.equal(candidates[0].section, 'Lark groups')
  assert.equal(candidates[0].description, 'Group')
  assert.equal(await registered.codec.serialize(JSON.stringify({ k: 'doc', id: 'T', t: '发布说明', u: 'https://example.feishu.cn/docx/T' })), '@"发布说明" (Lark doc https://example.feishu.cn/docx/T)')
  assert.equal(await registered.codec.serialize(JSON.stringify({ k: 'user', id: 'ou_1', t: '陈一鸣', u: 'oc_dm' })), '@陈一鸣 (Lark user ou_1, DM oc_dm)')
  assert.equal(await registered.codec.serialize(JSON.stringify({ k: 'chat', id: 'oc_1', t: 'Team' })), '@Team (Lark group oc_1)')
}

async function testSetupGuidance() {
  const client = loadClient()
  globalThis.fetch = async (target) => {
    if (String(target).includes('/status')) {
      return { ok: true, json: async () => ({ ok: true, status: { installed: false, ready: false, problem: 'missing' } }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  }
  let registered = null
  const ctx = {
    get: () => undefined,
    effect: (fn) => fn(),
    inject: (_deps, fn) => {
      fn(ctx)
      return () => {}
    },
    inputTriggers: {
      registerSource(source) {
        registered = source
        return () => {}
      },
    },
    slots: { inject: () => () => {}, register: () => () => {} },
  }
  client.apply(ctx)
  await new Promise((resolve) => setTimeout(resolve, 30))
  const candidates = await registered.candidates(
    { sessionId: 's1' },
    { query: '任意', signal: new AbortController().signal, position: 'inline', drilled: false },
  )
  assert.equal(candidates.length, 1, '缺 lark-cli 时只给一行引导')
  assert.equal(candidates[0].name, '飞书引用未就绪')
  assert.ok(candidates[0].description.includes('设置'))
  const picked = registered.onPick({ candidate: candidates[0], session: { sessionId: 's1' }, position: 'inline', via: 'menu', action: 'pick' })
  assert.equal(picked, 'handled')
}

await testHost()
console.log('· host ok')
testClientHelpers()
console.log('· helpers ok')
await testClientSurfaces()
console.log('· surfaces ok')
await testEnglishCopy()
await testSetupGuidance()
console.log('· english ok')
console.log('dsh-lark-mention smoke: all assertions passed')
// lark-cli child stdio can keep the loop alive; the assertions are done.
process.exit(0)
