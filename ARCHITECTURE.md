# 架构与公开接口

这个插件只用了 DSH 文档化的公开扩展点，没有导入 `@deepseek-ai/*` 运行时包，也没有猴补、没有改别人的 DOM 或组件。下面按「用了什么 / 为什么 / 代价」说明，方便升级时回归。

## 两半结构

```
lib/index.js    宿主半边：定位 lark-cli，注册 /dsh-lark-mention-api 的只读路由
lib/client.js   浏览器半边：@ 候选源、粘贴解析、设置页分区
cordis.patch.yml  把宿主半边插进 profile
```

客户端文件是手写的 CJS bundle。harness 的模块加载器要求
`window.__ModuleLoader__.load({ id, factory })` 包装，平台模块（React 等）从冻结模块表里
`require`。本插件只用到 React，没有构建步骤。

## 怎么找到 lark-cli

候选按优先级排：配置里的 `larkCli`、`DSH_LARK_CLI`、PATH 各目录、各 node 安装前缀下的
`lib/node_modules/@larksuite/cli/scripts/run.js`。前四个都没命中时，用 `process.execPath` 跑
`npm-cli.js root -g` 再找一次。

所有候选都先 realpath，再逐个别跑 `--version`，第一个跑通的缓存下来。命中 PATH 的 `lark-cli`
通常是软链或 `#!/usr/bin/env node` 脚本，直接执行会在没有 node 的 PATH 里失败，所以这里只把它
换成旁边的包入口，用 DSH 自己的 node 去跑。只有显式配置的候选才允许作为可执行文件直接跑。

缓存每次使用前用 `existsSync` 复核一遍：升级换了 node 版本、换了前缀，旧路径失效就会重新探测。
`/status?refresh=1` 立即重探。

## 用到的接口

| 接口 | 性质 | 用途 |
|---|---|---|
| `ctx.webServer.register({ kind: 'exact', path, handler })` | 宿主服务公开方法 | 五条只读路由 |
| `ctx.effect` | Cordis 核心 | 注册与释放 |
| `ctx.inject([...], cb)` | Cordis 核心 | 等 `conversation` / `sessions` / `uiSession` / `slots` / `locale` 就绪 |
| `ctx.inputTriggers.registerSource(src)` | 客户端公开服务 | `@` 候选与 pick 结果 |
| `ctx.conversation.input.for(actx)` | 客户端公开服务 | 拿到会话输入门面，读写草稿 |
| `ctx.uiSession.adapter.current` | 客户端公开服务 | 当前会话绑定（`key` + 作用域 `ctx`） |
| `ctx.slots.inject` + `ctx.slots.register({ name: 'settings.section', ... })` | 槽位公开 API | 设置页「飞书引用」分区 |
| `ctx.locale.getSnapshot()` | 客户端公开服务 | 中英文案切换 |
| React（模块表）、`fetch`、`document`、Node builtins | 平台基础设施 | 渲染、请求、样式注入、进程调用 |

## 三条关键取舍

### 1. 引用序列化成可读文本，不是 XML 标签

发送后气泡由 `projectUserText` 渲染，它只识别 `@[label](dsh-session:…)`、`@名称`、`/命令` 三种 token，没有按来源扩展渲染的钩子。自定义标签只会原样显示成文字。

所以序列化落在 `@名称 (飞书<类型> <标识>)` 这个形状：`@名称` 会被渲染成行内 chip，括号里的 id 作为普通文本留给模型。代价是 chip 图标只有 `session / file / folder` 三种，群聊借 session、文档借 file。

### 2. 粘贴解析只动「末尾 + 新出现」的链接

`SessionInput` 没有公开的「读当前选区 / 恢复选区」接口，而 `insertReference` 插入后会把光标放到 chip 之后。为了不打断用户，解析只在两个条件下启动：

- 链接是草稿的最后一段（后面只有空白）；
- 这条 URL 不在上一次草稿里（这样 Cmd+Z 撤销后不会被自动转回去）。

正确性靠 `draftRev`：解析回来时如果草稿变过，这次替换直接放弃。

### 3. 路由是 loopback 上的原始 HTTP

`webServer.register` 本身是公开接口，但插件自己处理 `req/res`，不经过 Remote/授权层。五条路由都是只读查询，绑定在 127.0.0.1，没有额外鉴权。长期使用建议补 Host/Origin 校验。

## 数据流

```
浏览器 @ 候选  ──fetch──▶ /chats?q= /people?q= /docs?q=  ──▶ lark-cli（缓存后本地过滤）
浏览器 粘贴链接 ──fetch──▶ /inspect?url=                  ──▶ lark-cli drive +inspect
浏览器 设置页   ──fetch──▶ /status                        ──▶ lark-cli --version / config show / whoami
```

群名册和私聊名册在宿主侧缓存后本地过滤：`@` 菜单每次按键都会查询，不能每个键都起一个进程。通讯录和文档搜索调用 CLI，按 query 缓存。

## 升级时要回归的点

- `settings.section` 的注册形状（`{ name, id, order, label }`）和组件拿到的 props；
- `conversation.input.for(actx)` 是否存在，以及 `insertReference` 的坐标语义（detect 坐标，`draftRev` 做 CAS）；
- `uiSession.adapter.current` 返回的绑定是否仍带 `key` 与作用域 `ctx`；
- `projectUserText` 对 `@名称` 的识别规则（前面必须是空白或行首）；
- lark-cli 的 `config show` / `whoami` 输出字段（`available`、`onBehalfOf.userName`）；
- `/status` 的 `resolved` 与 `tried` 字段，设置页按它们渲染诊断；
- 插件配置的两个键 `larkCli` / `nodePath`。插件没有导出 Schemastery `Config`，cordis 会把 row 的
  `config` 原样传进 `apply`，未知键记成 `configWarning` 展示，不会让插件激活失败。
