/**
 * Browser half of @saafo/dsh-lark-mention.
 *
 * Two surfaces, both fed by the host's /dsh-lark-mention-api routes:
 *
 *   1. An `@` trigger source with three groups — group chats, people (merged
 *      directory hits and existing p2p chats), and cloud documents. Picking one
 *      inserts an atomic reference chip.
 *
 *   2. A pasted-link unfurler. No paste hook exists, so this watches the
 *      composer's published InputState instead: when a *freshly pasted* Lark
 *      link ends the draft, it asks the host for the title and replaces that
 *      span with the same kind of chip. The replacement is CAS-guarded by
 *      draftRev, so any typing during the round trip drops the rewrite.
 *
 * Reference serialization stays on this half: the chip's codec is what turns a
 * picked chat, person or document into model-visible text.
 */
window.__ModuleLoader__.load({
	id: "@saafo/dsh-lark-mention",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const react = require('react')
		const h = react.createElement

		const API = 'dsh-lark-mention-api'
		const SOURCE = 'lark'

		/** Resolve a host route against document.baseURI so subpath reverse proxies keep their prefix. */
		function apiUrl(suffix) {
			const path = `${API}${suffix}`
			if (typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI !== '') {
				try {
					return new URL(path, document.baseURI).href
				} catch {
					// Fall back to the relative path if baseURI is malformed.
				}
			}
			return path
		}
		const SEARCH_DEBOUNCE_MS = 200
		const RETRY_ATTEMPT_MS = 300
		const MAX_DRAFT_LENGTH = 4000

		/** Every user-visible string; the active locale picks one table. */
		const COPY = {
			zh: {
				sectionGroup: '飞书群聊',
				sectionPeople: '飞书联系人',
				sectionDocs: '飞书云文档',
				chat: '群聊',
				topic: '话题群',
				dm: '私聊',
				person: '同事',
				doc: '云文档',
				unnamedChat: '(未命名群)',
				unnamedPerson: '(未命名联系人)',
				kindChat: '飞书群',
				kindUser: '飞书用户',
				kindDm: '飞书私聊',
				kindDoc: '飞书文档',
				dmShort: '私聊',
				peer: '对方',
				join: '，',
				settingsNav: '飞书引用',
				settingsTitle: '飞书引用',
				labelVersion: '版本',
				labelAccount: '账号',
				checking: '检测中…',
				statusReady: '已连接',
				statusUnreachable: '无法连接插件服务',
				unreachableHint: '请求宿主接口失败，请确认插件已启用并刷新页面后重试。',
				statusMissing: '未找到 lark-cli',
				statusUnrunnable: '已安装但无法执行',
				labelPath: '路径',
				triedTitle: '尝试过的位置',
				envLabel: '环境变量',
				configLabel: '插件配置',
				statusAuth: '未登录',
				statusConfig: '未配置应用',
				recheck: '重新检测',
				copy: '复制',
				copied: '已复制',
				copyFailed: '复制失败',
				installCmd: 'npx @larksuite/cli@latest install',
				skillsCmd: 'npx skills add larksuite/cli -g -y',
				skillsHint: '建议安装 Agent Skills，模型据此知道怎么调用 lark-cli。',
				configCmd: 'lark-cli config init --new',
				loginCmd: 'lark-cli auth login --recommend',
				setupTitle: '飞书引用未就绪',
				setupMissing: '未找到 lark-cli · 设置 → 飞书引用 查看安装命令',
				setupAuth: 'lark-cli 未登录 · 设置 → 飞书引用 查看登录命令',
				sectionSetup: '飞书配置',
				reopenHint: '装好并登录后点击「重新检测」即可。',
			},
			en: {
				sectionGroup: 'Lark groups',
				sectionPeople: 'Lark people',
				sectionDocs: 'Lark docs',
				chat: 'Group',
				topic: 'Topic group',
				dm: 'Direct message',
				person: 'Colleague',
				doc: 'Document',
				unnamedChat: '(unnamed group)',
				unnamedPerson: '(unnamed person)',
				kindChat: 'Lark group',
				kindUser: 'Lark user',
				kindDm: 'Lark DM',
				kindDoc: 'Lark doc',
				dmShort: 'DM',
				peer: 'peer',
				join: ', ',
				settingsNav: 'Lark mentions',
				settingsTitle: 'Lark mentions',
				labelVersion: 'Version',
				labelAccount: 'Account',
				checking: 'Checking…',
				statusReady: 'Connected',
				statusUnreachable: 'Host plugin unreachable',
				unreachableHint: 'Could not reach the host plugin API. Confirm the plugin is enabled and reload if needed.',
				statusMissing: 'lark-cli not found',
				statusUnrunnable: 'Installed, cannot run',
				labelPath: 'Path',
				triedTitle: 'Tried',
				envLabel: 'Environment',
				configLabel: 'Plugin config',
				statusAuth: 'Not signed in',
				statusConfig: 'App not configured',
				recheck: 'Check again',
				copy: 'Copy',
				copied: 'Copied',
				copyFailed: 'Copy failed',
				installCmd: 'npx @larksuite/cli@latest install',
				skillsCmd: 'npx skills add larksuite/cli -g -y',
				skillsHint: 'Install Agent Skills so the model knows how to call lark-cli.',
				configCmd: 'lark-cli config init --new',
				loginCmd: 'lark-cli auth login --recommend',
				setupTitle: 'Lark mentions not ready',
				setupMissing: 'lark-cli not found · Settings → Lark mentions has the install command',
				setupAuth: 'lark-cli not signed in · Settings → Lark mentions has the sign-in command',
				sectionSetup: 'Lark setup',
				reopenHint: 'Click Check again once it is installed and signed in.',
			},
		}

		/** Active copy; zh until the locale service answers otherwise. */
		let copy = COPY.zh

		/** Last lark-cli status the host reported; null until the first answer. */
		let status = null
		let statusPending = null
		let statusExpiresAt = 0

		/** Share normal probes. A manual recheck supersedes any earlier probe. */
		function loadStatus(force) {
			if (!force && statusPending !== null) return statusPending
			const request = ask(apiUrl(`/status${force ? '?refresh=1' : ''}`)).then((payload) => {
				if (statusPending !== request) return statusPending ?? status
				statusPending = null
				if (!payload?.status) {
					statusExpiresAt = 0
					return null
				}
				statusExpiresAt = Date.now() + 60_000
				status = payload.status
				return status
			})
			statusPending = request
			return request
		}

		/** Read the active locale once and keep it fresh when the service offers a feed. */
		function syncLocale(ctx) {
			try {
				const locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
				if (locale === null || locale === undefined) return
				const pick = () => {
					const active = String(locale.getSnapshot?.()?.active ?? 'zh').toLowerCase()
					copy = active.startsWith('en') ? COPY.en : COPY.zh
				}
				pick()
				locale.subscribe?.(pick)
			} catch {
				// No locale service: keep the zh table.
			}
		}

		/** Menu section labels; the group title itself stays hidden. */


		const LARK_DOMAINS = ['feishu.cn', 'larksuite.com', 'larkoffice.com', 'doubao.com']
		const DOMAIN_PATTERN = LARK_DOMAINS.map((domain) => domain.replaceAll('.', '\\.')).join('|')
		const PATH_PATTERN = '(?:docx|docs?|wiki|sheets|base|bitable|slides|mindnote|file|drive\\/(?:folder|file))'

		/** Lark links, self-delimiting: the token charset ends at the first non-token char. */
		const LINK_RE = new RegExp(
			`https?:\\/\\/(?:[A-Za-z0-9.-]+\\.)?(?:${DOMAIN_PATTERN})\\/${PATH_PATTERN}\\/[A-Za-z0-9_-]{20,40}(?:\\?[A-Za-z0-9=&%_.\\-]*)?`,
			'gi',
		)
		const LARK_HOST = new RegExp(`^(?:[a-z0-9-]+\\.)*(?:${DOMAIN_PATTERN})$`, 'i')
		const LARK_PATH = new RegExp(`^\\/${PATH_PATTERN}\\/`, 'i')

		/** Encode one reference payload: kind, id, label, and an extra id or URL. */
		function encode(meta) {
			return JSON.stringify(meta)
		}

		/** Decode a reference payload; malformed values fall back to plain text. */
		function decode(ref) {
			try {
				const meta = JSON.parse(ref)
				return meta !== null && typeof meta === 'object' ? meta : null
			} catch {
				return null
			}
		}

		/** A chip label the mention grammar can carry: no quotes, no newlines. */
		function visibleName(value) {
			return String(value ?? '')
				.replaceAll('"', '')
				.replaceAll(/\s+/g, ' ')
				.trim()
		}

		/** Whether a URL points at a Lark resource this plugin can title. */
		function isLarkLink(url) {
			let parsed
			try {
				parsed = new URL(url)
			} catch {
				return false
			}
			if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
			if (!LARK_HOST.test(parsed.hostname)) return false
			return LARK_PATH.test(parsed.pathname)
		}

		/**
		 * The first Lark link anywhere in the draft. No whitespace boundary is
		 * required: the token grammar is self-delimiting, so a link pasted
		 * against Chinese text still ends exactly where the link ends.
		 */
		function findLink(draft, occurrences = []) {
			LINK_RE.lastIndex = 0
			let candidate = null
			for (const match of draft.matchAll(LINK_RE)) {
				const url = match[0]
				if (url.length < 12 || !isLarkLink(url)) continue
				const start = match.index
				const end = start + url.length
				// A link already living inside a chip keeps its clipboard text in
				// the projection, so coverage is checked before it can win.
				if (coveredByChip(occurrences, start, end)) continue
				candidate = { url, start, end }
			}
			if (candidate === null) return null
			// Only a link that ends the draft is rewritten: replacing text above
			// the caret would move the user's selection.
			if (!/^\s*$/.test(draft.slice(candidate.end))) return null
			return candidate
		}

		/** Clipboard offsets count a chip as its full text; detect offsets count it as one char. */
		function toDetect(occurrences, index) {
			let shift = 0
			for (const occurrence of occurrences) {
				const end = occurrence.offset + occurrence.length
				if (end <= index) {
					shift += occurrence.length - 1
					continue
				}
				if (occurrence.offset < index) return -1
			}
			return index - shift
		}

		/** True when the span already lives inside an inserted chip. */
		function coveredByChip(occurrences, start, end) {
			return occurrences.some((occurrence) => occurrence.offset <= start && occurrence.offset + occurrence.length >= end)
		}

		/** Sleep that rejects as soon as the menu supersedes this request. */
		function pause(ms, signal) {
			return new Promise((resolve, reject) => {
				if (signal?.aborted === true) {
					reject(new Error('aborted'))
					return
				}
				const timer = setTimeout(resolve, ms)
				signal?.addEventListener('abort', () => {
					clearTimeout(timer)
					reject(new Error('aborted'))
				}, { once: true })
			})
		}

		/** One route call; a transport or business failure answers null. */
		async function ask(path, signal) {
			try {
				const response = await fetch(path, { signal })
				if (!response.ok) return null
				const payload = await response.json()
				return payload?.ok === true ? payload : null
			} catch {
				return null
			}
		}

		/** Flip to true to stream client diagnostics to the host's /log route. */
		const DEBUG = false

		/** Client-side diagnostics; failure to report is never a user-visible error. */
		function report(event, payload) {
			if (!DEBUG) return
			try {
				void fetch(apiUrl('/log'), {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ event, ...payload }),
				})
			} catch {
				// Diagnostics are best-effort by design.
			}
		}

		/** A single row that explains why nothing works, when lark-cli is missing. */
		function setupCandidate() {
			const missing = status !== null && status.installed === false
			return {
				name: copy.setupTitle,
				description: missing ? copy.setupMissing : copy.setupAuth,
				icon: 'file',
				section: copy.sectionSetup,
				value: encode({ k: 'setup' }),
			}
		}

		/** One chat row as a menu candidate. */
		function chatCandidate(chat) {
			return {
				name: chat.name || copy.unnamedChat,
				description: chat.description !== '' ? chat.description : chat.mode === 'topic' ? copy.topic : copy.chat,
				icon: 'session',
				section: copy.sectionGroup,
				value: encode({ k: 'chat', id: chat.id, t: chat.name || copy.unnamedChat }),
			}
		}

		/**
		 * One person as a menu candidate. The same row serves both questions:
		 * who this person is (identity + department) and what we talked about
		 * (the DM chat id rides in the reference).
		 */
		function personCandidate(person) {
			return {
				name: person.name || copy.unnamedPerson,
				description: person.department !== '' ? person.department : copy.person,
				icon: 'session',
				section: copy.sectionPeople,
				value: encode({ k: 'user', id: person.id, t: person.name || copy.unnamedPerson, d: person.department, u: person.dm }),
			}
		}

		/** One document row as a menu candidate. */
		function docCandidate(doc) {
			return {
				name: doc.title,
				description: doc.type === '' ? copy.doc : `${doc.type.toUpperCase()} · ${copy.doc}`,
				icon: 'file',
				section: copy.sectionDocs,
				value: encode({ k: 'doc', id: doc.token, t: doc.title, u: doc.url }),
			}
		}

		/** The `@` source: two cached rosters plus two debounced searches. */
		const source = {
			trigger: '@',
			name: SOURCE,
			order: 20,
			showGroupTitle: false,
			warm() {
				void loadStatus(false)
				void fetch(apiUrl('/chats?q='))
				void fetch(apiUrl('/people?q='))
			},
			async candidates(_session, request) {
				const query = String(request.query ?? '').trim()
				const signal = request.signal
				// An empty query opens the picker. Don't probe on every keystroke.
				if (statusPending || Date.now() >= statusExpiresAt || (query === '' && !status?.ready)) {
					await loadStatus(false)
					if (signal?.aborted) return []
				}
				if (status !== null && status.ready !== true) return [setupCandidate()]
				const param = encodeURIComponent(query)
				const search = (path) => (async () => {
					await pause(SEARCH_DEBOUNCE_MS, signal)
					return ask(path, signal)
				})().catch(() => null)

				const [chatPayload, peoplePayload, docPayload] = await Promise.all([
					ask(apiUrl(`/chats?q=${param}`), signal),
					query === '' ? ask(apiUrl('/people?q='), signal) : search(apiUrl(`/people?q=${param}`)),
					query === '' ? Promise.resolve(null) : search(apiUrl(`/docs?q=${param}`)),
				])

				const candidates = []
				for (const chat of chatPayload?.chats ?? []) candidates.push(chatCandidate(chat))
				for (const person of peoplePayload?.people ?? []) candidates.push(personCandidate(person))
				for (const doc of docPayload?.docs ?? []) candidates.push(docCandidate(doc))
				return candidates
			},
			onPick(pick) {
				const meta = decode(String(pick.candidate.value ?? ''))
				if (meta === null) return { text: pick.candidate.name }
				if (meta.k === 'setup') return 'handled'
				return {
					insert: {
						source: SOURCE,
						ref: encode(meta),
						label: pick.candidate.name,
						appearance: meta.k === 'doc' ? 'file' : 'session',
						clipboardText: meta.k === 'doc' ? (meta.u ?? pick.candidate.name) : `@${meta.t}`,
					},
				}
			},
			codec: {
				clipboardText(ref) {
					const meta = decode(ref)
					if (meta === null) return ref
					return meta.k === 'doc' ? (meta.u ?? meta.t ?? ref) : `@${meta.t ?? ''}`
				},
				async serialize(ref) {
					const meta = decode(ref)
					if (meta === null) return ref
					const name = visibleName(meta.t)
					// The transcript renders user text through projectUserText, which
					// only knows '@[label](dsh-session:…)', '@name' tokens and '/cmd'.
					// So the wire form stays readable: an '@' token becomes a chip and
					// the ids ride along as plain text the model can still use.
					if (meta.k === 'doc') {
						const link = meta.u === undefined || meta.u === '' ? meta.id : meta.u
						return `@"${name}" (${copy.kindDoc} ${link})`
					}
					if (meta.k === 'dm') {
						const other = meta.u === undefined || meta.u === '' ? '' : `${copy.join}${copy.peer} ${meta.u}`
						return `@${name} (${copy.kindDm} ${meta.id}${other})`
					}
					if (meta.k === 'user') {
						const dm = meta.u === undefined || meta.u === '' ? '' : `${copy.join}${copy.dmShort} ${meta.u}`
						return `@${name} (${copy.kindUser} ${meta.id}${dm})`
					}
					return `@${name} (${copy.kindChat} ${meta.id})`
				},
			},
		}

		/** The renderer's current session binding, or null when no session is selected. */
		function currentBinding(ctx) {
			try {
				const observable = ctx.uiSession?.adapter?.current
				if (observable === null || observable === undefined) return null
				if (typeof observable.getSnapshot === 'function') return observable.getSnapshot() ?? null
				return typeof observable === 'object' ? observable : null
			} catch {
				return null
			}
		}

		/**
		 * Resolve one session's input facade. The binding's own scope context is
		 * the documented door (`for(actx)`); the id-addressed face is the
		 * fallback for bindings that come without one.
		 */
		function inputOf(ctx, binding, sessionId) {
			let byId = null
			let byCtx = null
			try {
				const hub = ctx.conversation?.input
				if (hub === null || hub === undefined) return null
				if (typeof sessionId === 'string' && sessionId !== '' && typeof hub.shell === 'function') {
					try {
						byId = hub.shell(sessionId)
					} catch {
						byId = null
					}
				}
				if (binding?.ctx !== undefined && typeof hub.for === 'function') {
					try {
						byCtx = hub.for(binding.ctx)
					} catch {
						byCtx = null
					}
				}
			} catch {
				return null
			}
			return byId ?? byCtx
		}

		/** Replace one detected link with a document chip once the title arrives. */
		async function unfurl(input, hit, draftRev) {
			const payload = await ask(apiUrl(`/inspect?url=${encodeURIComponent(hit.url)}`))
			report('inspect', { ok: payload !== null, title: payload?.doc?.title ?? null })
			if (payload === null || payload.doc === undefined) return false
			if (typeof payload.doc.title !== 'string' || payload.doc.title.trim() === '') return false
			const now = input.state.getSnapshot()
			if (now === null || now === undefined || now.phase !== 'plain' || now.draftRev !== draftRev) {
				report('inspect-stale', { rev: draftRev, current: now?.draftRev ?? null, phase: now?.phase ?? null })
				return false
			}
			const start = toDetect(now.occurrences ?? [], hit.start)
			const end = toDetect(now.occurrences ?? [], hit.end)
			if (start < 0 || end <= start) return false
			const before = input.state.getSnapshot()
			const applied = input.insertReference(
				{
					source: SOURCE,
					ref: encode({ k: 'doc', id: payload.doc.token, t: payload.doc.title, u: payload.doc.url }),
					label: payload.doc.title,
					appearance: payload.doc.type === 'folder' ? 'folder' : 'file',
					clipboardText: hit.url,
				},
				{ start, end, draftRev: now.draftRev },
			)
			const after = input.state.getSnapshot()
			const changed = after?.draft !== before?.draft || (after?.occurrences?.length ?? 0) !== (before?.occurrences?.length ?? 0)
			report('insert', { applied, changed, chips: after?.occurrences?.length ?? -1 })
			return applied && changed
		}

		/**
		 * Watch one composer.
		 *
		 * Two rules keep the rewrite from surprising the user:
		 *  - only a link that ends the draft is considered (replacing text above
		 *    the caret would move the selection);
		 *  - only a link that was *not* in the previous draft is considered, so a
		 *    link the user deliberately reverted (Cmd+Z) stays plain text, and an
		 *    attempt that lost the race with typing is not retried forever.
		 *
		 * Correctness rides on the draft revision, not on a timer: the pass refuses
		 * to rewrite when the draft moved while the title was fetched.
		 * @param input - the session's input facade.
		 * @param attempted - per-session URL -> last attempt time, shared across the subscription.
		 * @returns disposer removing the subscription.
		 */
		function watchDraft(input, attempted) {
			let running = false
			let lastScan = ''
			let previousDraft = null

			/** Resolve the freshly pasted trailing link, then stop. */
			const runPass = async (previous) => {
				if (running) return
				running = true
				try {
					const state = input.state.getSnapshot()
					if (state === null || state === undefined || state.phase !== 'plain') return
					const draft = state.draft
					if (typeof draft !== 'string' || draft === '' || draft.length > MAX_DRAFT_LENGTH) return
					const occurrences = state.occurrences ?? []
					const hit = findLink(draft, occurrences)
					const signature = `${hit === null ? '' : hit.url}|${occurrences.length}`
					if (signature !== lastScan) {
						lastScan = signature
						report('scan', { hit: hit === null ? null : hit.url, chips: occurrences.length })
					}
					if (hit === null) return
					if (previous.includes(hit.url)) {
						report('skip-known', { url: hit.url })
						return
					}
					const last = attempted.get(hit.url)
					if (last !== undefined && Date.now() - last < RETRY_ATTEMPT_MS) return
					attempted.set(hit.url, Date.now())
					await unfurl(input, hit, state.draftRev)
				} catch (error) {
					report('pass-failed', { message: String(error?.message ?? error) })
				} finally {
					running = false
				}
			}

			const scan = () => {
				const state = input.state.getSnapshot()
				if (state === null || state === undefined || state.phase !== 'plain') return
				const draft = state.draft
				if (typeof draft !== 'string' || draft.length > MAX_DRAFT_LENGTH) return
				const previous = previousDraft
				previousDraft = draft
				// The first observation only seeds the baseline: a restored draft is
				// not a fresh paste and must not be rewritten on session open.
				if (previous === null || draft === '') return
				if (!LARK_DOMAINS.some((domain) => draft.includes(domain))) return
				void runPass(previous)
			}

			const off = input.state.subscribe(scan)
			return () => {
				off()
			}
		}

		/** Settings styles: the host's own type scale, spacing rhythm and tokens. */
		const CSS = [
			'.dsh-lark-card{display:flex;flex-direction:column;max-width:560px;padding:16px;background:var(--dsw-alias-settings-card-fill);border-radius:var(--dsw-radius-xl)}',
			'.dsh-lark-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0}',
			'.dsh-lark-title{margin:0;font-size:16px;font-weight:500;line-height:24px;color:var(--dsw-alias-label-primary)}',
			'.dsh-lark-pill{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
			'.dsh-lark-pill-warn{color:var(--dsw-alias-state-warn-label)}',
			'.dsh-lark-pill-error{color:var(--dsw-alias-state-error-primary)}',
			'.dsh-lark-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-label-tertiary)}',
			'.dsh-lark-dot-ok{background:var(--dsw-alias-state-success-primary)}',
			'.dsh-lark-dot-warn{background:var(--dsw-alias-state-warn-label)}',
			'.dsh-lark-dot-error{background:var(--dsw-alias-state-error-primary)}',
			'.dsh-lark-meta{display:flex;flex-direction:column;gap:4px;margin-top:14px}',
			'.dsh-lark-meta-row{display:flex;align-items:baseline;gap:12px;font-size:13px;line-height:20px}',
			'.dsh-lark-meta-label{min-width:40px;flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
			'.dsh-lark-meta-value{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}',
			'.dsh-lark-mono{font-family:var(--ds-font-family-code)}',
			'.dsh-lark-cmd{display:flex;align-items:center;gap:10px;margin-top:14px;min-height:40px;padding:4px 6px 4px 12px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}',
			'.dsh-lark-cmd code{flex:1;min-width:0;font-family:var(--ds-font-family-code);font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-all;padding:6px 0}',
			'.dsh-lark-tried{display:flex;flex-direction:column;gap:2px;margin-top:12px}',
			'.dsh-lark-fix{display:flex;flex-direction:column}',
			'.dsh-lark-fix .dsh-lark-tried-title{margin:12px 0 0}',
			'.dsh-lark-fix .dsh-lark-cmd{margin-top:4px}',
			'.dsh-lark-tried-title{margin:0 0 2px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
			'.dsh-lark-tried-row{display:flex;gap:8px;align-items:baseline;min-width:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
			'.dsh-lark-tried-path{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--ds-font-family-code);color:var(--dsw-alias-label-secondary)}',
			'.dsh-lark-tried-why{flex:none;max-width:55%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--ds-font-family-code)}',
			'.dsh-lark-hint{margin:10px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
			'.dsh-lark-actions{display:flex;justify-content:flex-end;margin-top:16px}',
			'.dsh-lark-actions .dsh-lark-btn{margin-right:-10px}',
			'.dsh-lark-btn{display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 10px;font:inherit;font-size:12px;line-height:18px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;white-space:nowrap}',
			'.dsh-lark-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
			'.dsh-lark-btn-primary{padding:0 12px;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}',
			'.dsh-lark-btn-primary:hover{background:var(--dsw-alias-button-primary-hover);color:var(--dsw-alias-label-primary-foreground)}',
		].join('\n')

		/** Install the stylesheet once per page. */
		function ensureStyles() {
			try {
				if (document.querySelector('style[data-dsh-lark-mention-css]') !== null) return
				const style = document.createElement('style')
				style.setAttribute('data-dsh-lark-mention-css', '')
				style.textContent = CSS
				document.head.appendChild(style)
			} catch {
				// A host without a document still renders the section unstyled.
			}
		}

		/**
		 * Write text to the clipboard. `navigator.clipboard` can be absent or reject
		 * (focus or permission), so fall back to the selection-based copy that
		 * Electron windows still honour.
		 * @param text - the string to copy.
		 * @returns whether the clipboard accepted it.
		 */
		async function copyText(text) {
			try {
				if (typeof navigator?.clipboard?.writeText === 'function') {
					await navigator.clipboard.writeText(text)
					return true
				}
			} catch {
				// Fall through to the selection-based path.
			}
			try {
				const area = document.createElement('textarea')
				area.value = text
				area.setAttribute('readonly', '')
				area.style.position = 'fixed'
				area.style.top = '-1000px'
				area.style.opacity = '0'
				document.body.appendChild(area)
				area.select()
				const ok = document.execCommand('copy')
				document.body.removeChild(area)
				return ok
			} catch {
				return false
			}
		}

		/** Derive everything one card shows from a status envelope. */
		function describe(status, phase, t) {
			const pending = phase === 'loading' && status === null
			const unreachable = phase === 'error' && status === null
			const missing = status !== null && status.problem === 'missing'
			const unrunnable = status !== null && status.problem === 'unrunnable'
			const needsConfig = status !== null && status.problem === 'config'
			const signedOut =
				status !== null && status.installed === true && status.ready !== true && !needsConfig && !unrunnable
			const ready = status !== null && status.ready === true
			const tone = pending ? 'idle' : ready ? 'ok' : unreachable || missing || unrunnable ? 'error' : 'warn'
			const summary = pending
				? t.checking
				: unreachable
					? t.statusUnreachable
					: missing
						? t.statusMissing
						: unrunnable
							? t.statusUnrunnable
							: needsConfig
								? t.statusConfig
								: signedOut
									? t.statusAuth
									: ready
										? t.statusReady
										: t.statusUnreachable
			/** Why lark-cli could not be found or started; the fix is a path, not an install. */
			const broken = missing || unrunnable
			const tried = Array.isArray(status?.tried)
				? status.tried.filter((row) => row !== null && typeof row === 'object' && row.ok !== true)
				: []
			return {
				pending,
				unreachable,
				missing,
				unrunnable,
				needsConfig,
				signedOut,
				ready,
				tone,
				summary,
				broken,
				tried,
				command: missing
					? `${t.installCmd}\n${t.skillsCmd}`
					: unrunnable
						? t.installCmd
						: needsConfig
							? t.configCmd
							: signedOut
								? t.loginCmd
								: !broken && !unreachable && status !== null && status.skills !== true
									? t.skillsCmd
									: '',
				hint: unreachable ? t.unreachableHint : broken || needsConfig || signedOut ? t.reopenHint : t.skillsHint,
				version: typeof status?.version === 'string'
					? status.version.replace(/^lark-cli\s+version\s+/i, '')
					: '',
				account: typeof status?.identity?.user === 'string' ? status.identity.user : '',
				path: typeof status?.resolved?.entry === 'string' ? status.resolved.entry : '',
				warning: typeof status?.configWarning === 'string' ? status.configWarning : '',
				envLine: 'DSH_LARK_CLI=/path/to/lark-cli',
				configBlock: [
					'- id: dsh-lark-mention',
					'  config:',
					'    larkCli: /path/to/lark-cli',
				].join('\n'),
			}
		}

		/** One copy button: it reports its own outcome, keyed so rows do not share state. */
		function copyButton(key, text, handlers, t, primary) {
			const state = handlers.copied
			const mine = state !== null && state !== undefined && state.key === key
			const label = mine ? (state.ok === true ? t.copied : t.copyFailed) : t.copy
			return h(
				'button',
				{
					key: `copy-${key}`,
					type: 'button',
					className: primary === true ? 'dsh-lark-btn dsh-lark-btn-primary' : 'dsh-lark-btn',
					onClick: () => handlers.onCopy(text, key),
				},
				label,
			)
		}

		/** One card: title and status, metadata, the blocking command, and the actions. */
		function renderCard(view, t, handlers) {
			const pillClass = `dsh-lark-pill${view.pending || view.ready ? '' : view.unreachable || view.missing || view.unrunnable ? ' dsh-lark-pill-error' : ' dsh-lark-pill-warn'}`
			const rows = [
				h('div', { key: 'head', className: 'dsh-lark-head' }, [
					h('h3', { key: 'title', className: 'dsh-lark-title' }, t.settingsTitle),
					h('span', { key: 'pill', className: pillClass }, [
						h('span', { key: 'dot', className: `dsh-lark-dot dsh-lark-dot-${view.tone}` }),
						h('span', { key: 'text' }, view.summary),
					]),
				]),
			]

			if (view.ready && (view.version !== '' || view.account !== '' || view.path !== '')) {
				const meta = []
				if (view.version !== '') {
					meta.push(h('div', { key: 'version', className: 'dsh-lark-meta-row' }, [
						h('span', { key: 'label', className: 'dsh-lark-meta-label' }, t.labelVersion),
						h('span', { key: 'value', className: 'dsh-lark-meta-value dsh-lark-mono' }, view.version),
					]))
				}
				if (view.account !== '') {
					meta.push(h('div', { key: 'account', className: 'dsh-lark-meta-row' }, [
						h('span', { key: 'label', className: 'dsh-lark-meta-label' }, t.labelAccount),
						h('span', { key: 'value', className: 'dsh-lark-meta-value' }, view.account),
					]))
				}
				if (view.path !== '') {
					meta.push(h('div', { key: 'path', className: 'dsh-lark-meta-row' }, [
						h('span', { key: 'label', className: 'dsh-lark-meta-label' }, t.labelPath),
						h('span', { key: 'value', className: 'dsh-lark-meta-value dsh-lark-mono', title: view.path }, view.path),
					]))
				}
				rows.push(h('div', { key: 'meta', className: 'dsh-lark-meta' }, meta))
			}

			if (view.unrunnable && view.tried.length > 0) {
				rows.push(h('div', { key: 'tried', className: 'dsh-lark-tried' }, [
					h('p', { key: 'title', className: 'dsh-lark-tried-title' }, t.triedTitle),
					...view.tried.slice(0, 6).map((row, index) =>
						h('div', { key: `row-${index}`, className: 'dsh-lark-tried-row' }, [
							h('span', { key: 'path', className: 'dsh-lark-tried-path', title: String(row.candidate ?? '') }, String(row.candidate ?? '')),
							h('span', { key: 'why', className: 'dsh-lark-tried-why' }, String(row.reason ?? '')),
						]),
					),
				]))
			}

			if (view.command !== '') {
				rows.push(h('div', { key: 'command', className: 'dsh-lark-cmd' }, [
					h('code', { key: 'text' }, view.command),
					copyButton('command', view.command, handlers, t, true),
				]))
				rows.push(h('p', { key: 'hint', className: 'dsh-lark-hint' }, view.hint))
			} else if (view.unreachable) {
				rows.push(h('p', { key: 'hint', className: 'dsh-lark-hint' }, view.hint))
			}

			// Only an install that exists yet refuses to run needs the manual
			// escape hatches; a plain "not installed" is answered by the command.
			if (view.unrunnable) {
				rows.push(h('div', { key: 'fix', className: 'dsh-lark-fix' }, [
					h('p', { key: 'env-label', className: 'dsh-lark-tried-title' }, t.envLabel),
					h('div', { key: 'env', className: 'dsh-lark-cmd' }, [
						h('code', { key: 'text' }, view.envLine),
						copyButton('env', view.envLine, handlers, t),
					]),
					h('p', { key: 'config-label', className: 'dsh-lark-tried-title' }, t.configLabel),
					h('div', { key: 'config', className: 'dsh-lark-cmd' }, [
						h('code', { key: 'text' }, view.configBlock),
						copyButton('config', view.configBlock, handlers, t),
					]),
				]))
			}

			if (view.warning !== '') {
				rows.push(h('p', { key: 'warning', className: 'dsh-lark-hint' }, view.warning))
			}

			rows.push(h('div', { key: 'actions', className: 'dsh-lark-actions' }, [
				h('button', {
					key: 'recheck',
					type: 'button',
					className: 'dsh-lark-btn',
					onClick: handlers.onRecheck,
				}, t.recheck),
			]))

			return h('div', { className: 'dsh-lark-card' }, rows)
		}

		/** Settings card: reloads the status and renders it. */
		function LarkSettings() {
			const pair = react.useState({ phase: 'loading', status: null })
			const state = pair[0]
			const setState = pair[1]
			const copiedPair = react.useState(null)
			const copied = copiedPair[0]
			const setCopied = copiedPair[1]

			const load = react.useCallback((force) => {
				setState((previous) => ({ phase: 'loading', status: previous.status }))
				void loadStatus(force).then((result) => {
					setState({ phase: result === null ? 'error' : 'ready', status: result })
				})
			}, [])

			react.useEffect(() => {
				load(false)
			}, [load])

			const t = copy
			const view = describe(state.status, state.phase, t)
			const handlers = {
				copied,
				onCopy: (text, key) => {
					void copyText(text).then((ok) => setCopied({ ok: ok === true, key }))
				},
				onRecheck: () => {
					setCopied(null)
					load(true)
				},
			}

			return renderCard(view, t, handlers)
		}

		/** Service presence without property access: a missing cordis service throws. */
		function has(ctx, name) {
			try {
				return ctx.get(name) !== undefined
			} catch {
				return false
			}
		}

		function apply(ctx) {
			syncLocale(ctx)
			void loadStatus(false)
			ctx.effect(() => ctx.inputTriggers.registerSource(source), 'dsh-lark-mention: @ source')
			report('apply', { trigger: true, conversation: has(ctx, 'conversation'), sessions: has(ctx, 'sessions') })

			ctx.inject(['slots'], (slotsCtx) => {
				try {
					ensureStyles()
					slotsCtx.effect(
						() =>
							slotsCtx.slots.inject('settings.section', () =>
								slotsCtx.slots.register(
									{ name: 'settings.section', id: 'lark-mention', order: 60, label: () => copy.settingsNav },
									LarkSettings,
								),
							),
						'dsh-lark-mention: settings section',
					)
				} catch (error) {
					report('settings-failed', { message: String(error?.message ?? error) })
				}
			})

			// The picker only needs the trigger registry, so it registers even
			// before the conversation services exist. The unfurl watcher waits
			// for them instead of holding the whole plugin back.
			let injected = false
			ctx.inject(['conversation', 'sessions', 'uiSession'], (scoped) => {
				injected = true
				try {
					const hub = scoped.conversation?.input
					report('inject', {
						hub: Boolean(hub),
						keys: hub === undefined ? [] : Object.keys(hub).slice(0, 16),
						shell: typeof hub?.shell,
					})
					watchSession(scoped)
				} catch (error) {
					report('inject-failed', { message: String(error?.message ?? error) })
				}
			})
			// If the conversation services never arrive, say so instead of
			// leaving a silent half-working plugin.
			setTimeout(() => {
				if (!injected) report('inject-timeout', { conversation: has(ctx, 'conversation'), sessions: has(ctx, 'sessions') })
			}, 2000)
		}

		/**
		 * Attach to every composer the hub currently owns. The session list's
		 * `current` is not always populated when the plugin mounts, so the hub's
		 * resident shell map is the authoritative roster; a slow sweep picks up
		 * sessions materialized later.
		 */
		function watchSession(ctx) {
			const attached = new Map()
			let timer
			let lastSweep = ''

			const attach = (id, input) => {
				if (attached.has(id)) return
				if (input === null || input === undefined) return
				if (typeof input.state?.subscribe !== 'function') {
					report('attach-skip', { id, state: Boolean(input.state) })
					return
				}
				const attempted = new Map()
				const off = watchDraft(input, attempted)
				attached.set(id, () => {
					off()
					attempted.clear()
				})
				report('attach', { id, insert: typeof input.insertReference })
			}

			const sweep = () => {
				try {
					const binding = currentBinding(ctx)
					const sessionId = typeof binding?.key === 'string' ? binding.key : undefined
					if (sessionId !== undefined && sessionId !== '') attach(sessionId, inputOf(ctx, binding, sessionId))
					const picture = `${sessionId ?? ''}:${binding?.ctx !== undefined}:${attached.size}`
					if (picture === lastSweep) return
					lastSweep = picture
					report('sweep', {
						key: sessionId ?? null,
						bindingCtx: binding?.ctx !== undefined,
						hubFor: typeof ctx.conversation?.input?.for,
						attached: attached.size,
					})
				} catch (error) {
					report('sweep-failed', { message: String(error?.message ?? error) })
				}
			}

			ctx.effect(() => {
				sweep()
				timer = setInterval(sweep, 1500)
				let unsubscribe = () => {}
				try {
					const observable = ctx.uiSession?.adapter?.current
					if (typeof observable?.subscribe === 'function') unsubscribe = observable.subscribe(sweep)
				} catch {
					// Selection changes still land on the sweep interval.
				}
				return () => {
					clearInterval(timer)
					unsubscribe()
					for (const off of attached.values()) off()
					attached.clear()
				}
			}, 'dsh-lark-mention: unfurl watcher')
		}

		const inject = ['inputTriggers']

		exports.name = 'dsh-lark-mention'
		exports.inject = inject
		exports.apply = apply
		exports._internals = { apiUrl, findLink, toDetect, coveredByChip, isLarkLink, decode, LINK_RE, LarkSettings, describe, renderCard, COPY }
		return module.exports;
	}
});
