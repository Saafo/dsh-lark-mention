/**
 * Smoke test: the host's pure helpers plus a live read-only run of its routes,
 * then the browser bundle against a fake cordis context. Set
 * DSH_LARK_LIVE=1 to also exercise the real lark-cli routes.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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
function callRoute(route, url, method = 'GET', headers = {}) {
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
    route.handler({ method, url, headers, on() {}, destroy() {} }, res)
  })
}

async function testHost() {
  const mod = await import(pathToFileURL(join(root, 'lib/index.js')).href)
  assert.equal(mod.name, 'dsh-lark-mention')
  assert.deepEqual(mod.inject, ['webServer'])

  const { cleanTitle, filterRows, parseJsonOutput, toChat, toContact, toDm, toDoc, createCli } = mod._internals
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
    const cli = createCli({ config: {} })
    const resolution = await cli.resolve()
    assert.equal(resolution.ok, true, `lark-cli resolved: ${resolution.message ?? ''}`)
    assert.ok(typeof resolution.entry === 'string' && resolution.entry.endsWith('.js'), 'entry is the run.js file')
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
  assert.ok(status.body.status.resolved?.entry?.endsWith('.js'), 'status names the resolved entry')
  assert.ok(Array.isArray(status.body.status.tried), 'status carries the attempt trail')
  assert.equal(status.body.status.tried.at(-1)?.ok, true, 'the last attempt is the one that worked')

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

/** Write a fake installed package; its entry prints a version banner. */
function fakePackage(prefix, version) {
  const entry = join(prefix, 'lib', 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js')
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(entry, `console.log(${JSON.stringify(version)})\n`)
  return entry
}

async function testStatusCache() {
  const mod = await import(pathToFileURL(join(root, 'lib/index.js')).href)
  const base = mkdtempSync(join(tmpdir(), 'dsh-lark-status-'))
  try {
    // A forced check should replace the normal cached answer for all clients.
    const entry = fakePackage(join(base, 'status'), 'lark-cli version 9.9.9')
    const setReady = (ready) => writeFileSync(entry, `
      console.log(process.argv[2] === 'whoami' ? '{"available":${ready}}' : 'lark-cli version 9.9.9')
    `)
    const routes = new Map()
    mod.apply({
      effect: (fn) => fn(),
      webServer: { register: (route) => routes.set(route.path, route) },
    }, { larkCli: entry })
    const path = '/dsh-lark-mention-api/status'
    const check = async (suffix = '') => (await callRoute(routes.get(path), path + suffix)).body.status.ready
    setReady(false)
    assert.equal(await check(), false)
    setReady(true)
    assert.equal(await check('?refresh=1'), true)
    setReady(false)
    assert.equal(await check(), true, '普通请求应复用刚刚强刷的结果')

    // Cross-origin browser requests are rejected; matching Origin/Host pass.
    const crossOrigin = await callRoute(routes.get(path), path, 'GET', {
      host: '127.0.0.1:3000',
      origin: 'https://evil.example',
    })
    assert.equal(crossOrigin.status, 403)
    assert.equal(crossOrigin.body.ok, false)

    const sameOrigin = await callRoute(routes.get(path), path, 'GET', {
      host: '127.0.0.1:3000',
      origin: 'http://127.0.0.1:3000',
    })
    assert.equal(sameOrigin.status, 200)
    assert.equal(sameOrigin.body.ok, true)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

/**
 * Resolution fixtures, all offline: a symlinked global install, a Linux-style
 * prefix outside PATH, a PATH hit that cannot run, nothing at all, config
 * precedence, and the npm-root fallback.
 */
async function testResolution() {
  const mod = await import(pathToFileURL(join(root, 'lib/index.js')).href)
  const { createCli, buildCandidates, normalizeConfig, probeStatus } = mod._internals
  const base = mkdtempSync(join(tmpdir(), 'dsh-lark-cli-'))

  try {
    // 1. Global install reached through a symlink on PATH.
    const prefixOne = join(base, 'one')
    const entryOne = fakePackage(prefixOne, 'lark-cli version 9.9.9')
    mkdirSync(join(prefixOne, 'bin'), { recursive: true })
    symlinkSync(entryOne, join(prefixOne, 'bin', 'lark-cli'))
    const cliOne = createCli({
      config: {},
      env: { PATH: join(prefixOne, 'bin') },
      home: join(base, 'home-one'),
      systemPrefixes: [],
    })
    const one = await cliOne.resolve()
    assert.equal(one.ok, true, 'a symlinked CLI resolves')
    assert.equal(one.via, 'path', 'it is attributed to PATH')
    assert.equal(one.entry, realpathSync(entryOne), 'the entry is the realpath, not the shim')
    assert.equal(one.version, 'lark-cli version 9.9.9')

    // 2. Linux-style prefix under the home directory, absent from PATH.
    const homeTwo = join(base, 'home-two')
    const prefixTwo = join(homeTwo, '.local', 'nodejs', 'node-v26.13.1-linux-x64')
    const entryTwo = fakePackage(prefixTwo, 'lark-cli version 1.0.100')
    const cliTwo = createCli({ config: {}, env: { PATH: '' }, home: homeTwo, systemPrefixes: [] })
    const two = await cliTwo.resolve()
    assert.equal(two.ok, true, 'a home-relative prefix resolves without PATH')
    assert.equal(two.via, 'prefix')
    assert.equal(two.entry, realpathSync(entryTwo))

    // 3. PATH hit whose shim needs `env node` and has no package beside it:
    //    it must not be executed, and the status must say "unrunnable".
    const prefixThree = join(base, 'three')
    const marker = join(prefixThree, 'executed')
    mkdirSync(join(prefixThree, 'bin'), { recursive: true })
    writeFileSync(
      join(prefixThree, 'bin', 'lark-cli'),
      `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x')\n`,
      { mode: 0o755 },
    )
    const cliThree = createCli({ config: {}, env: { PATH: join(prefixThree, 'bin') }, home: join(base, 'home-three'), systemPrefixes: [] })
    const three = await cliThree.resolve()
    assert.equal(three.ok, false, 'an unrunnable shim does not resolve')
    assert.equal(three.exists, true, 'the shim is still reported as present')
    assert.equal(existsSync(marker), false, 'the shim was never executed')
    const statusThree = await probeStatus(cliThree, false)
    assert.equal(statusThree.problem, 'unrunnable', 'the status separates unrunnable from missing')
    assert.equal(statusThree.installed, true)
    assert.ok(statusThree.tried.length > 0, 'the attempt trail is exported')
    assert.ok(statusThree.tried.some((row) => String(row.reason ?? '').includes('run.js beside')), 'the reason names the missing package')

    // 4. Nothing anywhere.
    const cliFour = createCli({ config: {}, env: { PATH: '' }, home: join(base, 'home-four'), systemPrefixes: [] })
    const four = await cliFour.resolve()
    assert.equal(four.ok, false)
    assert.equal(four.exists, false)
    const statusFour = await probeStatus(cliFour, false)
    assert.equal(statusFour.problem, 'missing')
    assert.equal(statusFour.installed, false)

    // 5. An explicit config path wins over PATH.
    const prefixPath = join(base, 'five-path')
    const entryPath = fakePackage(prefixPath, 'lark-cli version 1.1.1')
    mkdirSync(join(prefixPath, 'bin'), { recursive: true })
    symlinkSync(entryPath, join(prefixPath, 'bin', 'lark-cli'))
    const entryConfig = fakePackage(join(base, 'five-config'), 'lark-cli version 2.2.2')
    const cliFive = createCli({
      config: { larkCli: entryConfig },
      env: { PATH: join(prefixPath, 'bin') },
      home: join(base, 'home-five'),
      systemPrefixes: [],
    })
    const five = await cliFive.resolve()
    assert.equal(five.ok, true)
    assert.equal(five.via, 'config', 'config outranks PATH')
    assert.equal(five.version, 'lark-cli version 2.2.2')

    // 6. An explicit executable override may be a plain script.
    const shim = join(base, 'six', 'lark-cli')
    mkdirSync(dirname(shim), { recursive: true })
    writeFileSync(shim, '#!/bin/sh\necho "lark-cli version 4.4.4"\n', { mode: 0o755 })
    const cliSix = createCli({ config: { larkCli: shim }, env: { PATH: '' }, home: join(base, 'home-six'), systemPrefixes: [] })
    const six = await cliSix.resolve()
    assert.equal(six.ok, true)
    assert.equal(six.via, 'config')
    assert.equal(six.version, 'lark-cli version 4.4.4')

    // 7. Last resort: npm's own global root, reached through npm-cli.js.
    const homeSeven = join(base, 'home-seven')
    const npmCli = join(homeSeven, '.npm-global', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
    mkdirSync(dirname(npmCli), { recursive: true })
    const globalRoot = join(base, 'seven-root')
    writeFileSync(npmCli, `console.log(${JSON.stringify(globalRoot)})\n`)
    const entrySeven = join(globalRoot, '@larksuite', 'cli', 'scripts', 'run.js')
    mkdirSync(dirname(entrySeven), { recursive: true })
    writeFileSync(entrySeven, 'console.log("lark-cli version 3.3.3")\n')
    const cliSeven = createCli({ config: {}, env: { PATH: '' }, home: homeSeven, systemPrefixes: [] })
    const seven = await cliSeven.resolve()
    assert.equal(seven.ok, true, 'npm root -g finds an install the prefixes missed')
    assert.equal(seven.via, 'npm-root')
    assert.equal(seven.version, 'lark-cli version 3.3.3')

    // 8. Candidate order and config diagnostics.
    const rows = buildCandidates({
      config: { larkCli: '/cfg/cli' },
      env: { PATH: '/a:/b', DSH_LARK_CLI: '/env/cli' },
      home: '/home/example',
      systemPrefixes: ['/sys'],
    })
    assert.deepEqual(
      rows.slice(0, 4).map((row) => [row.path, row.via]),
      [['/cfg/cli', 'config'], ['/env/cli', 'env'], ['/a/lark-cli', 'path'], ['/b/lark-cli', 'path']],
      'explicit overrides come before PATH',
    )
    const settings = normalizeConfig({ larkCli: '~/bin/lark-cli', nope: true })
    assert.equal(settings.larkCli.endsWith(join('bin', 'lark-cli')), true)
    assert.deepEqual(settings.unknown, ['nope'], 'unknown keys become a diagnostic')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

function loadClient(options = {}) {
  const code = readFileSync(join(root, 'lib/client.js'), 'utf8')
  let factory = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          assert.equal(entry.id, '@saafo/dsh-lark-mention')
          factory = entry.factory
        },
      },
    },
    document: options.document,
    fetch: (...args) => globalThis.fetch(...args),
  }
  const fn = new Function('window', 'document', 'fetch', 'URL', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', code)
  fn(sandbox.window, sandbox.document, sandbox.fetch, URL, setTimeout, clearTimeout, setInterval, clearInterval)
  assert.ok(factory !== null, 'bundle registers a factory')
  const reactStub = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    Fragment: 'fragment',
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

  // larkoffice.com (with and without subdomain), doubao.com, and drive/bitable paths.
  const larkOffice = `https://acme.larkoffice.com/docx/${TOKEN}`
  const larkOfficeBare = `https://larkoffice.com/wiki/${TOKEN}`
  const doubaoDoc = `https://www.doubao.com/docx/${TOKEN}`
  const driveFolder = `https://example.feishu.cn/drive/folder/${TOKEN}`
  const driveFile = `https://acme.larkoffice.com/drive/file/${TOKEN}`
  const bitable = `https://example.larksuite.com/bitable/${TOKEN}`
  for (const href of [larkOffice, larkOfficeBare, doubaoDoc, driveFolder, driveFile, bitable]) {
    assert.equal(isLarkLink(href), true, `recognized as Lark link: ${href}`)
    assert.equal(findLink(`看下 ${href}`)?.url, href, `detected at end of draft: ${href}`)
  }

  // English copy must not leak Chinese strings.
  for (const [key, value] of Object.entries(client._internals.COPY.en)) {
    assert.equal(/[\u4e00-\u9fff]/.test(value), false, `COPY.en.${key} should be English`)
  }

  // Relative API URLs resolve against document.baseURI across root, subpath proxy, and Desktop.
  assert.equal(client._internals.apiUrl('/status'), 'dsh-lark-mention-api/status')
  const proxied = loadClient({ document: { baseURI: 'https://proxy.example/user/dev/proxy/dsh/' } })
  assert.equal(proxied._internals.apiUrl('/status'), 'https://proxy.example/user/dev/proxy/dsh/dsh-lark-mention-api/status')
  assert.equal(proxied._internals.apiUrl('/chats?q=a'), 'https://proxy.example/user/dev/proxy/dsh/dsh-lark-mention-api/chats?q=a')
  const rootHosted = loadClient({ document: { baseURI: 'http://127.0.0.1:3000/' } })
  assert.equal(rootHosted._internals.apiUrl('/status'), 'http://127.0.0.1:3000/dsh-lark-mention-api/status')
  const desktop = loadClient({ document: { baseURI: 'dsh-app://app/' } })
  assert.equal(desktop._internals.apiUrl('/status'), 'dsh-app://app/dsh-lark-mention-api/status')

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

/** Flatten a rendered node tree into the strings it carries. */
function texts(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) texts(child, out)
    return out
  }
  texts(node.children, out)
  return out
}

/** The settings card must explain a resolvable-but-broken install. */
function testSettingsStates() {
  const client = loadClient()
  const { describe, renderCard, COPY } = client._internals
  const t = COPY.zh
  const handlers = { copied: null, onCopy: () => {}, onRecheck: () => {} }

  const unrunnable = describe(
    {
      installed: true,
      ready: false,
      problem: 'unrunnable',
      version: '',
      identity: null,
      skills: true,
      resolved: null,
      tried: [{ candidate: '/opt/example/bin/lark-cli', via: 'path', ok: false, reason: 'no run.js beside it' }],
    },
    'ready',
    t,
  )
  assert.equal(unrunnable.summary, '已安装但无法执行')
  assert.equal(unrunnable.tone, 'error')
  assert.equal(unrunnable.broken, true)
  assert.equal(unrunnable.tried.length, 1)

  const cards = texts(renderCard(unrunnable, t, handlers))
  assert.ok(cards.includes('尝试过的位置'), 'the tried list has a heading')
  assert.ok(cards.includes('/opt/example/bin/lark-cli'), 'the tried path is shown')
  assert.ok(cards.includes('no run.js beside it'), 'the failure reason is shown')
  assert.ok(
    cards.some((line) => line.includes('DSH_LARK_CLI=')),
    'the environment override is offered',
  )
  assert.ok(
    cards.some((line) => line.includes('larkCli: /path/to/lark-cli')),
    'the config snippet is offered',
  )

  const missing = describe({ installed: false, ready: false, problem: 'missing', skills: false }, 'ready', t)
  assert.equal(missing.summary, '未找到 lark-cli')
  assert.ok(missing.command.includes('@larksuite/cli@latest install'), 'install command is proposed')
  assert.ok(missing.command.includes('skills add'), 'skills command rides along')

  // A plain "not installed" is answered by the command alone: no manual
  // configuration is offered, because normal installs need none.
  const missingCard = texts(renderCard(missing, t, handlers))
  assert.equal(
    missingCard.some((line) => line.includes('DSH_LARK_CLI=')),
    false,
    'no environment override is pushed at ordinary users',
  )
  assert.equal(
    missingCard.some((line) => line.includes('larkCli:')),
    false,
    'no config snippet is pushed at ordinary users',
  )

  const ready = describe(
    {
      installed: true,
      ready: true,
      problem: '',
      version: 'lark-cli version 1.0.100',
      identity: { user: '陈一鸣' },
      skills: true,
      resolved: { entry: '/opt/example/lib/node_modules/@larksuite/cli/scripts/run.js', via: 'prefix' },
    },
    'ready',
    t,
  )
  const readyCard = texts(renderCard(ready, t, handlers))
  assert.ok(readyCard.includes('1.0.100'), 'the version is displayed')
  assert.ok(readyCard.includes('陈一鸣'), 'the account is displayed')
  assert.ok(readyCard.some((line) => line.includes('scripts/run.js')), 'the resolved path is displayed')
  assert.equal(readyCard.includes('尝试过的位置'), false, 'a healthy install shows no diagnostics')

  // An HTTP/transport failure must not masquerade as "lark-cli not found".
  const unreachable = describe(null, 'error', t)
  assert.equal(unreachable.unreachable, true)
  assert.equal(unreachable.tone, 'error')
  assert.equal(unreachable.summary, t.statusUnreachable)
  assert.equal(unreachable.command, '')
  const unreachableCard = texts(renderCard(unreachable, t, handlers))
  assert.ok(unreachableCard.includes(t.statusUnreachable))
  assert.ok(unreachableCard.includes(t.unreachableHint))
  assert.equal(unreachableCard.includes(t.statusMissing), false)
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
      const isFolder = href.includes('%2Fdrive%2Ffolder%2F')
      const token = href.match(/(?:docx|folder)%2F([A-Za-z0-9_-]+)/)?.[1] ?? tokens.T1
      const docUrl = isFolder ? `https://acme.larkoffice.com/drive/folder/${token}` : url(token)
      return {
        ok: true,
        json: async () => ({
          ok: true,
          doc: { token, title: isFolder ? '产品资料' : '发布说明', url: docUrl, type: isFolder ? 'folder' : 'docx' },
        }),
      }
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

  // A trailing folder link on larkoffice.com gets folder chip appearance.
  inserted.length = 0
  const folderHref = `https://acme.larkoffice.com/drive/folder/${tokens.T2}`
  inputSnapshot = { draft: `目录 ${folderHref}`, phase: 'plain', draftRev: 16, occurrences: [] }
  await settle()
  assert.equal(inserted.length, 1)
  assert.equal(inserted[0].reference.appearance, 'folder')
  assert.equal(inserted[0].reference.label, '产品资料')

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
  let status = { installed: false, ready: false, problem: 'missing' }
  const checks = []
  let delay
  globalThis.fetch = async (target) => {
    if (String(target).includes('/status')) {
      checks.push(String(target))
      const result = status
      await delay
      return { ok: true, json: async () => ({ ok: true, status: result }) }
    }
    if (String(target).includes('/chats')) {
      return { ok: true, json: async () => ({ ok: true, chats: [{ id: 'oc_1', name: 'Team' }] }) }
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
  await new Promise(setImmediate)
  const candidates = await registered.candidates(
    { sessionId: 's1' },
    { query: '任意', signal: new AbortController().signal, position: 'inline', drilled: false },
  )
  assert.equal(candidates.length, 1, '缺 lark-cli 时只给一行引导')
  assert.equal(candidates[0].name, '飞书引用未就绪')
  assert.ok(candidates[0].description.includes('设置'))
  const picked = registered.onPick({ candidate: candidates[0], session: { sessionId: 's1' }, position: 'inline', via: 'menu', action: 'pick' })
  assert.equal(picked, 'handled')

  const openMenu = () => registered.candidates(
    { sessionId: 's1' },
    { query: '', signal: new AbortController().signal, position: 'inline', drilled: false },
  )
  const unavailable = status
  status = { installed: true, ready: true }
  const card = client._internals.LarkSettings()
  const recheck = card.children.flatMap((row) => row.children).find((child) => child?.props?.key === 'recheck')
  recheck.props.onClick()
  await new Promise(setImmediate)
  assert.ok(checks.at(-1).endsWith('/status?refresh=1'))
  const afterRecheck = checks.length
  assert.equal((await openMenu())[0].name, 'Team', '重新检测已连接后，同一页的 @ 菜单应恢复群聊')
  assert.equal(checks.length, afterRecheck, '直接使用设置页的检测结果')

  // A slow prewarm must not undo a more recent manual check.
  status = unavailable
  let release
  delay = new Promise((resolve) => { release = resolve })
  registered.warm()
  delay = undefined
  status = { installed: true, ready: true }
  recheck.props.onClick()
  await new Promise(setImmediate)
  release()
  await new Promise(setImmediate)
  const count = checks.length
  assert.equal((await openMenu())[0].name, 'Team', '迟到的预热结果不能覆盖重新检测')
  assert.equal(checks.length, count, '就绪状态仍有效时无需再查')

  status = unavailable
  const now = Date.now
  try {
    Date.now = () => now() + 61_000
    assert.equal((await openMenu())[0].name, '飞书引用未就绪', '就绪状态过期后重新检查')
  } finally {
    Date.now = now
  }
  status = { installed: true, ready: true }
  const before = checks.length
  const menus = await Promise.all([openMenu(), openMenu()])
  assert.equal(menus[0][0].name, 'Team', '未就绪后再次输入 @ 应自动恢复')
  assert.equal(checks.length, before + 1, '并发查询复用一次状态请求')
  assert.ok(checks.at(-1).endsWith('/status'), '自动重试保留宿主缓存')

  // Subpath reverse proxy: every request carries the mount prefix, and a failed
  // status probe is not cached for 60s.
  const proxyClient = loadClient({ document: { baseURI: 'https://proxy.example/alice/dev/proxy/dsh/' } })
  const seenUrls = []
  let failStatus = true
  globalThis.fetch = async (target) => {
    const href = String(target)
    seenUrls.push(href)
    if (href.includes('/status')) {
      if (failStatus) return { ok: false, status: 404, json: async () => ({}) }
      return { ok: true, json: async () => ({ ok: true, status: { installed: true, ready: true } }) }
    }
    if (href.includes('/chats')) return { ok: true, json: async () => ({ ok: true, chats: [{ id: 'oc_1', name: 'ProxyTeam' }] }) }
    return { ok: true, json: async () => ({ ok: true, people: [] }) }
  }
  let proxySource = null
  const proxyCtx = {
    get: () => undefined,
    effect: (fn) => fn(),
    inject: (_deps, fn) => {
      fn(proxyCtx)
      return () => {}
    },
    inputTriggers: {
      registerSource(source) {
        proxySource = source
        return () => {}
      },
    },
    slots: { inject: () => () => {}, register: () => () => {} },
  }
  proxyClient.apply(proxyCtx)
  await new Promise(setImmediate)
  assert.ok(
    seenUrls.includes('https://proxy.example/alice/dev/proxy/dsh/dsh-lark-mention-api/status'),
    'initial status probe keeps reverse-proxy subpath',
  )
  failStatus = false
  const recovered = await proxySource.candidates(
    { sessionId: 's1' },
    { query: '', signal: new AbortController().signal, position: 'inline', drilled: false },
  )
  assert.equal(recovered[0].name, 'ProxyTeam', 'failed status probe retries immediately once reachable')
  assert.ok(
    seenUrls.every((href) => href.startsWith('https://proxy.example/alice/dev/proxy/dsh/dsh-lark-mention-api/')),
    'all client fetches stay under document.baseURI',
  )
}

await testResolution()
console.log('· resolution ok')
await testStatusCache()
await testHost()
console.log('· host ok')
testClientHelpers()
console.log('· helpers ok')
await testClientSurfaces()
console.log('· surfaces ok')
testSettingsStates()
console.log('· settings ok')
await testEnglishCopy()
await testSetupGuidance()
console.log('· english ok')
console.log('dsh-lark-mention smoke: all assertions passed')
// lark-cli child stdio can keep the loop alive; the assertions are done.
process.exit(0)
