<p align="center">
  <img src="icon.svg" width="64" height="64" alt="飞书引用图标" />
</p>

<h1 align="center">dsh-lark-mention</h1>

<p align="center">
  <a href="README.md">English</a> | 中文
</p>

<p align="center">
  <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness（DSH）</a> 插件：给输入框加上飞书 <code>@</code> 选择器和粘贴链接自动解析。
</p>

<p align="center">
  <img src="assets/demo-mention-zh.svg" alt="飞书引用 @ 候选菜单与发送格式预览" width="840" />
</p>

<p align="center">
  <img src="assets/demo-unfurl-zh.svg" alt="粘贴飞书链接自动解析为标题引用 chip" width="840" />
</p>

- **输入 `@`**：在三组候选里挑 **飞书群聊**、**飞书联系人**（通讯录搜索 + 已有私聊）、**飞书云文档**。
- **粘贴链接**：在草稿末尾粘贴飞书文档或云盘链接，自动解析标题并替换成引用 chip。

两条入口都依赖本机 [`lark-cli`](https://github.com/larksuite/cli)。发送后，引用会展开成带标题和飞书主键的可读文本，模型可直接调用 `lark-cli` 读取消息或文档。

## 安装

直接从 GitHub 安装到 DSH 的 `web` profile：

```bash
dsh plugin --profile web add github:Saafo/dsh-lark-mention
```

或者从本地目录安装：

```bash
dsh plugin --profile web add link:/path/to/dsh-lark-mention
```

组合包默认启用。安装后刷新一次窗口，浏览器端模块才会加载。

### 前置依赖

- DSH `>=0.2.1-rc.2`
- 本机装好 [`lark-cli`](https://github.com/larksuite/cli) 并完成用户授权（`lark-cli whoami` 返回可用身份）

```bash
npx @larksuite/cli@latest install
npx skills add larksuite/cli -g -y
lark-cli config init --new
lark-cli auth login --recommend
```

装好插件后，设置页会多一个 **飞书引用** 分区，展示 `lark-cli` 的安装、应用配置和登录状态，附带一键复制命令和「重新检测」按钮。如果尚未安装或未登录，输入 `@` 会先给一行引导；完成登录后点「重新检测」或再次输入 `@` 即可恢复，无需刷新窗口。

> 两条安装命令管两件事：`@larksuite/cli` 提供可执行文件 `lark-cli`，`skills add` 把 `lark-*` 说明装进 `~/.claude/skills`（或 `~/.agents/skills`），让模型知道具体子命令的用法。

## 引用格式

候选菜单和 chip 内部存的是同一份 JSON：

```json
{"k":"chat","id":"oc_…","t":"星海研发群"}
{"k":"user","id":"ou_…","t":"陈一鸣","d":"平台组","u":"oc_…"}
{"k":"doc","id":"<token>","t":"发布流程说明","u":"https://acme.larkoffice.com/docx/<token>"}
```

发送时按当前界面语言（中文或英文）序列化成可读文本：

```text
@星海研发群 (飞书群 oc_…)
@陈一鸣 (飞书用户 ou_…，私聊 oc_…)
@林知远 (飞书私聊 oc_…，对方 ou_…)
@"发布流程说明" (飞书文档 https://acme.larkoffice.com/docx/<token>)
```

模型拿到主键后的对应取数命令：

| 引用 | 用途 | 命令 |
|---|---|---|
| 群 | 群消息 | `lark-cli im +chat-messages-list --chat-id <id>` |
| 人 | 他/她在群里的发言 | `lark-cli im +messages-search --sender <id>` |
| 人 | 私聊记录 | `lark-cli im +chat-messages-list --chat-id <dm>` |
| 文档 | 文档正文 | `lark-cli docs +fetch --token <token>` |

## 粘贴识别规则

- 识别 `feishu.cn`、`larksuite.com`、`larkoffice.com`、`doubao.com`（有无租户子域名均可）下的 `/docx/`、`/doc/`、`/docs/`、`/wiki/`、`/sheets/`、`/base/`、`/bitable/`、`/slides/`、`/mindnote/`、`/file/`、`/drive/folder/`、`/drive/file/` 链接。
- token 长度 20–40 位，允许带 `?from=…` 等查询参数。
- **只处理草稿末尾的链接**：后面只能跟空白或结束。替换会改变光标位置，而输入框没有公开的选区恢复接口，所以不碰中间的链接。
- **只处理本次新出现的链接**：URL 在上一次草稿里已经存在就不动，这样按 `Cmd+Z` / `Ctrl+Z` 撤销后不会立刻又变回 chip。
- **靠 `draftRev` 防竞态**：解析期间草稿变过就直接放弃替换。
- 只有 `drive +inspect` 成功且标题非空时才替换，失败不改动任何字符。

## 配置

插件在宿主进程里自动查找 `lark-cli`，并用 DSH 自己的 Node（`process.execPath`）执行包里的 `run.js`，服务进程的 `PATH` 里没有 `node` 也能正常运行。常规装法（`PATH`、fnm、nvm、asdf、mise、volta、Homebrew、`~/.local/nodejs/*`、`npm root -g`）都能自动找到，无需额外配置。

装在非标准路径（容器镜像、自定义 prefix）时，在 profile 的 `cordis.patch.yml` 里指定：

```yaml
- id: dsh-lark-mention
  config:
    larkCli: /path/to/lark-cli
```

| 配置项 | 作用 |
|---|---|
| `larkCli` | 指定安装前缀目录、`scripts/run.js` 或可执行文件路径（优先级高于环境变量 `DSH_LARK_CLI`） |
| `nodePath` | 执行 `run.js` 用的 Node 路径，默认 `process.execPath` |

## 项目结构

```text
package.json        组合包清单（dsh.bundle.patch + dsh.client.platform=web）
cordis.patch.yml    挂载宿主半边
lib/index.js        宿主：定位 lark-cli，暴露 /dsh-lark-mention-api/* 路由
lib/client.js       浏览器：@ 触发器源、粘贴解析、设置页卡片（手写 JS，无构建步骤）
locale/             插件市场展示文案与中英文详情页指针
assets/             README 矢量演示图
tests/smoke.mjs     离线单元测试 + 可选真实 lark-cli 联机测试
ARCHITECTURE.md     用到的公开接口、设计取舍、升级回归点
CHANGELOG.md        变更记录
```

宿主路由（带同源校验）：

```text
GET      /dsh-lark-mention-api/chats?q=      群名表（缓存后本地过滤）
GET      /dsh-lark-mention-api/people?q=     合并花名册：通讯录搜索 + 已有私聊
GET      /dsh-lark-mention-api/docs?q=       docs +search（按 query 缓存）
GET      /dsh-lark-mention-api/inspect?url=  drive +inspect，返回 type/title/token
GET      /dsh-lark-mention-api/status        lark-cli 状态与登录身份（60s 缓存，?refresh=1 强刷）
GET/POST /dsh-lark-mention-api/log           客户端诊断环形缓冲（配合 DEBUG）
```

浏览器半边直接手写 CJS bundle（按 `window.__ModuleLoader__.load` 包装，设置页用 `React.createElement`），没有 JSX，也不需要打包器。

## 测试

```bash
npm run check       # 语法检查 + 离线测试（不依赖 lark-cli）
npm run test:live   # 额外跑真实路由（需要本机已授权的 lark-cli）
```

如需一并验证真实文档标题解析，通过环境变量传入你有权限访问的链接：

```bash
DSH_LARK_TEST_DOC_URL="https://<tenant>.larkoffice.com/docx/<token>" npm run test:live
```

不传时该断言自动跳过，其余联机断言照常执行。

## 排障

- 宿主侧报错会在 DSH 日志里打印 `[dsh-lark-mention] /dsh-lark-mention-api/... failed: …`。
- 客户端诊断默认关闭，把 [lib/client.js](lib/client.js) 里的 `DEBUG` 改成 `true`，再请求 `GET /dsh-lark-mention-api/log` 可以查看各阶段事件。
- 装完看不到 `@` 分组：刷新一次窗口，再到「设置 → 飞书引用」确认连接状态。

## 已知限制

- **气泡渲染**：DSH 消息气泡（`projectUserText`）只识别 `@[label](dsh-session:…)`、`@名称` 和 `/命令`，没有按来源自定义渲染的钩子，因此引用只能落成 `@名称 (飞书<类型> <标识>)` 纯文本。
- **chip 图标**：输入框只提供 `session / file / folder` 三种样式，群聊和联系人复用 `session`，云盘文件夹用 `folder`，文档用 `file`。
- **静态标题**：chip 不可点击，标题在插入时确定，后续改名不会回填。
- **多链接粘贴**：连续粘贴多条链接时，只会解析末尾那一条，前面的保持原样。
- **只读边界**：插件只做候选查询和标题解析，不代发消息，不总结群聊，不缓存消息正文。

## 协议

[MIT](LICENSE)
