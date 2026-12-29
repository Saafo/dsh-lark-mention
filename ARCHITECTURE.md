# 架构与公开接口

这个插件只用 DSH 文档化的公开扩展点，不导入 `@deepseek-ai/*` 运行时包，也不修改别人的 DOM 或组件。下面按「用了什么 / 为什么 / 代价」记录，方便 DSH 升级时回归。

## 两半结构

```text
lib/index.js      宿主半边：定位 lark-cli，注册 /dsh-lark-mention-api/* 路由
lib/client.js     浏览器半边：@ 候选源、粘贴解析、设置页分区
cordis.patch.yml  把宿主半边插进 profile
```

客户端文件是手写的 CJS bundle：harness 的模块加载器要求 `window.__ModuleLoader__.load({ id, factory })` 包装，平台模块（React）从冻结模块表里 `require`。设置页直接写 `React.createElement`，没有 JSX，也没有构建步骤。

## 定位 lark-cli

候选按优先级排序：配置里的 `larkCli`、`DSH_LARK_CLI`、`PATH` 各目录、常见 Node 安装前缀下的 `lib/node_modules/@larksuite/cli/scripts/run.js`。前四类都没命中时，用 `process.execPath` 跑 `npm-cli.js root -g` 兜底一次。

所有候选先 `realpath`，再逐个跑 `--version`，第一个跑通的缓存下来。`PATH` 里的 `lark-cli` 通常是软链或 `#!/usr/bin/env node` 脚本，服务进程 `PATH` 里缺 `node` 时直接执行会失败，因此只取旁边的包入口，用 DSH 自己的 `node` 跑。只有显式配置的路径才允许作为可执行文件直接运行。

缓存每次使用前用 `existsSync` 复核：升级换了 Node 版本或换了前缀，旧路径失效会自动重探。`/status?refresh=1` 立即强刷并替换状态缓存实例，防止更早发起的普通探测晚返回时覆盖新结果。

## 用到的接口

| 接口 | 性质 | 用途 |
|---|---|---|
| `ctx.webServer.register({ kind: 'exact', path, handler })` | 宿主服务公开方法 | 6 条本地路由（5 条只读 + `/log` 诊断） |
| `ctx.effect` | Cordis 核心 | 注册与释放 |
| `ctx.inject([...], cb)` | Cordis 核心 | 等待 `conversation` / `sessions` / `uiSession` / `slots` / `locale` 就绪 |
| `ctx.inputTriggers.registerSource(src)` | 客户端公开服务 | `@` 候选与 pick 结果 |
| `ctx.conversation.input.for(actx)` | 客户端公开服务 | 拿会话输入门面，读写草稿 |
| `ctx.uiSession.adapter.current` | 客户端公开服务 | 当前会话绑定（`key` + 作用域 `ctx`） |
| `ctx.slots.inject` + `ctx.slots.register({ name: 'settings.section', ... })` | 槽位公开 API | 设置页「飞书引用」分区 |
| `ctx.locale.getSnapshot()` | 客户端公开服务 | 中英文案切换 |
| React（模块表）、`fetch`、`document`、Node 内置模块 | 平台基础设施 | 渲染、请求、样式注入、进程调用 |

## 三条关键取舍

### 1. 引用序列化成可读文本，不是 XML 标签

发送后的气泡由 `projectUserText` 渲染，只识别 `@[label](dsh-session:…)`、`@名称` 和 `/命令` 三种 token，没有按来源扩展渲染的钩子。自定义标签只会原样显示成文字。

因此序列化落在 `@名称 (飞书<类型> <标识>)` 这个形状：`@名称` 渲染成行内 chip，括号里的主键作为普通文本留给模型。代价是 chip 外观只有 `session / file / folder` 三种，群聊和联系人复用 `session`。

### 2. 粘贴解析只动「末尾 + 新出现」的链接

`SessionInput` 没有公开的「保存/恢复选区」接口，而 `insertReference` 插入后会把光标挪到 chip 之后。为了不打断输入，解析只在两个条件同时满足时触发：

- 链接位于草稿末尾（后面只有空白），域名匹配 `feishu.cn`、`larksuite.com`、`larkoffice.com`、`doubao.com`；
- 这条 URL 不在上一次草稿里（按 `Cmd+Z` / `Ctrl+Z` 撤销后不会自动转回去）。

正确性靠 `draftRev`：解析返回时只要草稿变过，就放弃替换。

### 3. 本地 HTTP 路由与同源校验

插件通过 `webServer.register` 注册 6 条路由，默认受 DSH `webServer` 自身的会话鉴权保护；插件侧再补一层同源检查（同时存在 `Origin` 与 `Host` 请求头时要求 host 一致，跨源返回 403），兼容远端 Web 部署和无 `Origin` 的本地/Electron 请求。

## 数据流

```text
浏览器 @ 候选   ──fetch──▶ /chats?q= /people?q= /docs?q=  ──▶ lark-cli（群与私聊缓存后本地过滤）
浏览器 粘贴链接 ──fetch──▶ /inspect?url=                  ──▶ lark-cli drive +inspect
浏览器 设置页   ──fetch──▶ /status                        ──▶ lark-cli --version / config show / whoami
```

## 升级时要回归的点

- `settings.section` 的注册形状（`{ name, id, order, label }`）及组件 props；
- `conversation.input.for(actx)` 是否存在，以及 `insertReference` 的坐标语义（detect 坐标，`draftRev` 做 CAS）；
- `uiSession.adapter.current` 返回的绑定是否仍带 `key` 与作用域 `ctx`；
- `projectUserText` 对 `@名称` 的识别规则（前面必须是空白或行首）；
- `lark-cli` 的 `config show` / `whoami` 输出字段（`available`、`onBehalfOf.userName`）；
- `/status` 的 `resolved` 与 `tried` 字段；
- 插件配置键 `larkCli` / `nodePath`。插件不导出 Schemastery `Config`，cordis 会把配置原样传入 `apply`，未知键只记 `configWarning`，不阻断激活。
