# dsh-lark-mention

DSH（DeepSeek Harness）插件：给输入框加两个飞书入口。

- 输入 `@`，从三组里挑：**飞书群聊 / 飞书联系人 / 飞书云文档**；
- 粘贴一个飞书文档链接，解析出标题并替换成引用 chip。

两条路都依赖本机的 `lark-cli`；没装或没登录时，`@` 里会先给一行引导，设置页里有安装/登录命令。

两者都会变成消息里的可读引用，模型拿到的是标题 + 飞书主键，可以直接接 `lark-cli` 取数。

## 安装

安装方式（从 GitHub 或本地路径）：

```bash
dsh plugin --profile web add link:/path/to/dsh-lark-mention
```

组合包默认启用；装好后刷新一次窗口，客户端半边才会加载。

装好后，设置页会多一个 **飞书引用** 分区：显示 lark-cli 是否安装、是否已登录，并给出对应的
命令（含一键复制）和「重新检测」。

依赖：

- DSH `>=0.2.1-rc.2`
- 本机装好 `lark-cli` 并完成授权（`lark-cli whoami` 能看到 user 身份）

插件在宿主进程里自己找 `lark-cli`，用 DSH 自己的 node 执行，所以服务进程的 PATH 里有没有 node 都不影响。

一般装法都不用管它：PATH 里的 `lark-cli`、fnm、nvm、asdf、mise、volta、Homebrew，以及
`~/.local/nodejs/*` 这类前缀都会被扫到。找到的每个候选都会跑一次 `--version` 实测。

装在别处的（容器镜像、自定义 prefix）才需要下面那一节。

## 引用格式

菜单候选和 chip 里存的是同一份 JSON：

```json
{"k":"chat","id":"oc_…","t":"星海科技"}
{"k":"user","id":"ou_…","t":"陈一鸣","d":"星海科技-平台组","u":"oc_…"}
{"k":"doc","id":"<token>","t":"发布流程说明","u":"https://example.feishu.cn/docx/<token>"}
```

`k` 种类，`id` 飞书主键（群 chat id / 人 open_id / 文档 token），`t` 显示名，`d` 部门，
`u` 附加 id（人的私聊 chat id、文档原始链接）。

发送时序列化成一行可读文本，四种形状一致 —— `@名称 (飞书<类型> <标识>)`：

```
@星海科技 (飞书群 oc_…)
@陈一鸣 (飞书用户 ou_…，私聊 oc_…)
@林知远 (飞书私聊 oc_…，对方 ou_…)
@"发布流程说明" (飞书文档 https://example.feishu.cn/docx/<token>)
```

文案跟随界面语言（读 `ctx.locale` 的 `active`，中英两套，其它语言回落中文）：

```
@Team (Lark group oc_…)
@陈一鸣 (Lark user ou_…, DM oc_…)
@"发布说明" (Lark doc https://example.feishu.cn/docx/<token>)
```

**为什么不是 XML 标签**：发送后的气泡由 `projectUserText` 渲染，它只识别
`@[label](dsh-session:…)`、`@名称` 和 `/命令` 三种 token，没有按来源扩展渲染的钩子。
自定义标签只会原样显示成文字，所以序列化必须落在这三种形状里。

对应的取数方式：

| 引用 | 用途 | 命令 |
|---|---|---|
| 群 | 群消息 | `im +chat-messages-list --chat-id <id>` |
| 人 | 他/她在群里的发言 | `im +messages-search --sender <id>` |
| 人 | 我和他/她的私聊 | `im +chat-messages-list --chat-id <dm>` |
| 文档 | 正文 | `docs +fetch --token <token>` |

## 粘贴识别规则

- 只认 `*.feishu.cn` / `*.larksuite.com` 下 `docx|doc|wiki|sheets|base|slides|mindnote|file` 的链接；
- token 必须 20–40 位，可带 `?from=…` 分享参数；
- **只处理草稿末尾的链接**：后面只能是空白或什么都没有。替换会移动选区，而 `SessionInput`
  没有公开的「保存/恢复选区」接口，所以不碰中间的链接；
- **只处理本次新出现的链接**：URL 在上一次草稿里已存在时不动。这条同时挡住
  「Cmd+Z 撤销后又自动转回 chip」和「解析途中被放弃后无限重试」；
- 粘贴后立即解析，正确性靠 `draftRev`：解析期间草稿变过就放弃这次替换；
- 只有 `drive +inspect` 成功且标题非空才替换，替换范围只覆盖链接本身；失败一个字符都不改。

## 结构

```
package.json        dsh.bundle.patch + dsh.client.platform=web
cordis.patch.yml    挂载宿主半边
dsh.plugin.json     插件清单
lib/index.js        宿主：定位 lark-cli，暴露 /dsh-lark-mention-api 只读路由
lib/client.js       浏览器：@ 触发器源 + 粘贴解析 + 设置页（手写 CJS bundle，无构建步骤）
locale/             市场展示用的中英文标题与描述
tests/smoke.mjs     宿主纯函数 + 客户端逻辑，默认离线
ARCHITECTURE.md     用到的公开接口、三条取舍、升级时的回归点
CHANGELOG.md        变更记录
```

宿主路由：

```
GET  /dsh-lark-mention-api/chats?q=       缓存的群名表，按 q 过滤
GET  /dsh-lark-mention-api/people?q=      合并花名册：通讯录搜索 + 已有私聊，去重后每行带 dm chat id
GET  /dsh-lark-mention-api/docs?q=        docs +search
GET  /dsh-lark-mention-api/inspect?url=   drive +inspect，返回 type/title/token
GET  /dsh-lark-mention-api/status         lark-cli 是否可用、身份是谁（60s 缓存，?refresh=1 强刷）
GET  /dsh-lark-mention-api/log            客户端诊断环形缓冲（配合 DEBUG）
```

群与私聊花名册在宿主侧缓存并本地过滤——`@` 菜单每次按键都会查询，不能每个键都起一个进程。
通讯录与文档搜索是真正的服务端搜索，按 query 缓存。

浏览器半边是手写的 CJS bundle：harness 的模块加载器要求
`window.__ModuleLoader__.load({ id, factory })` 包装，平台模块（React 等）从冻结模块表里
`require`。本插件没有 UI 组件，因此不需要任何打包器。

## 配置

| 配置项 | 作用 |
|---|---|
| `larkCli` | 指定 lark-cli 的位置。可以是安装前缀目录、`run.js` 路径，或可执行文件 |
| `nodePath` | 执行用的 node，默认 `process.execPath`，一般不用改 |

自动探测找不到时，才需要手动指定。在 profile 的 `cordis.patch.yml` 里加一条：

```yaml
- id: dsh-lark-mention
  config:
    larkCli: /home/you/.local/nodejs/node-v26.13.1-linux-x64
```

`larkCli` 写前缀目录、`run.js` 路径、或可执行文件都行。`DSH_LARK_CLI` 也能用，优先级低于配置。
设置页只在「装了但跑不起来」时才把这两个写法和尝试过的位置列出来；单纯没装的话，只给安装命令。

设置页的「飞书引用」分区把同一份状态展示给人看，三档对应三条命令：

| 状态 | 命令 | 说明 |
|---|---|---|
| 未找到 lark-cli | `npx @larksuite/cli@latest install`<br>`npx skills add larksuite/cli -g -y` | 第一条装 CLI（内部 `npm install -g @larksuite/cli`），第二条装 Agent Skills |
| 未配置应用 | `lark-cli config init --new` | 一次性配置 app 凭据，浏览器里完成 |
| 未登录 | `lark-cli auth login --recommend` | 设备码授权 |
| 已连接但缺 Skills | `npx skills add larksuite/cli -g -y` | 不阻塞插件，但模型需要它才知道怎么调 CLI |

> 两条命令解决的是两件事：`@larksuite/cli` 提供 `lark-cli` 可执行文件，
> `skills add` 把 `lark-*` 说明文档装进 `~/.claude/skills`（或 `~/.agents/skills`），
> 让 Agent 知道每个子命令该怎么用。只装前者，模型能跑命令但不熟用法；只装后者，命令根本不存在。

## 测试

```bash
npm test            # 离线：纯函数 + 客户端逻辑（假 cordis 上下文）
npm run test:live   # 额外跑真实路由（需要已授权的 lark-cli）
```

`test:live` 里那条「解析文档标题」的断言需要一个真实文档链接，仓库里不写死任何租户，
用环境变量传入：

```bash
DSH_LARK_TEST_DOC_URL="https://<tenant>.feishu.cn/docx/<token>" npm run test:live
```

不传时该断言自动跳过，其余联机断言（安装状态、群/人名册）照常跑。

## 排障

- 宿主侧失败会在 DSH 日志里打印 `[dsh-lark-mention] /dsh-lark-mention-api/... failed: …`；
- 客户端诊断默认关闭，把 `lib/client.js` 里的 `DEBUG` 改成 `true`，再 `GET /dsh-lark-mention-api/log`
  就能看到 `scan` / `inspect` / `insert` 几个阶段；
- `@` 里看不到分组：先确认客户端 bundle 加载了（刷新窗口），再确认组合包已启用。

## 已知限制与妥协

**渲染**

- 消息气泡只认三种 token（`@[label](dsh-session:…)`、`@名称`、`/命令`），没有按来源扩展渲染的钩子。引用只能序列化成 `@名称 (飞书<类型> <标识>)` 这种可读文本，文档链接在气泡里是一段纯文本 URL，不是可点击的 chip。
- chip 的外观只有 `session / file / folder` 三种，群聊借 session、文档借 file，图标语义不准确。
- chip 不可点击，`label` 是插入时缓存的，标题之后变了也不会回填。
- 语言切换只影响之后插入的引用，历史消息不重写。

**输入框**

- 粘贴解析只处理草稿**末尾**的链接，且要求这条 URL 是**本次新出现**的（撤销后不会自动转回 chip）。中间的链接一律不动，代价是连续粘贴多条时只能自动处理最后一条。
- 插入后光标会落在 chip 之后，这是 `insertReference` 的固有行为；只处理末尾链接把影响限制在刚粘贴的位置。
- `@` 候选人头有限（群 16、人 10、文档 8），超出部分靠继续输入关键词过滤。

**运行时**

- 依赖本机 `lark-cli` 以及 user 身份：没有 CLI 时 `@` 只给一行引导，没有登录时读不到任何数据。
- 宿主路由绑定在 loopback、不校验来源，只做只读查询；长期部署建议补 Host/Origin 校验。
- 自动探测覆盖 fnm、nvm、asdf、mise、volta、Homebrew 和 `~/.local/nodejs` 这类前缀。装在其他地方时，设置页会列出试过的位置和原因，配一个 `larkCli` 就好。
- 服务进程的 PATH 常常没有 node（Linux 下尤其），所以插件从不在 PATH 里裸执行 `lark-cli` 这个 `#!/usr/bin/env node` 脚本。
- 不做的事：不总结群聊、不代发消息、不缓存消息正文；这个插件只负责把飞书对象带进输入框。
