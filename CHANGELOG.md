# 变更记录

## 0.2.1-r.3

- 重写 lark-cli 定位：统一用 DSH 自己的 node 执行 realpath 后的 `run.js`，不再去找 node，也不再裸执行 PATH 里的脚本。
- 候选补上 Linux 常见的 npm 全局前缀（`~/.local/nodejs/*`、`~/.npm-global` 等），并加 `npm root -g` 兜底。
- 解析改成懒加载加 `--version` 实测：首个成功即缓存，失败留下 `tried` 明细。
- `/status` 增加 `resolved` 与 `tried`，并区分 `missing` 和 `unrunnable`。
- 新增 `larkCli` / `nodePath` 配置，可在 `cordis.patch.yml` 里持久指定。
- 设置页展示尝试过的位置、解析到的路径，并给 `DSH_LARK_CLI` 和配置片段各一个复制按钮。

## 0.2.1-r.2

- 补市场图标 `icon.svg`（对话气泡 + 三个点），`package.json` 增加 `icon` 字段与 `./icon` 导出。

## 0.2.1-r.1

首个版本。

- `@` 菜单：飞书群聊、飞书联系人、飞书云文档三组候选，选中插入引用 chip。
- 粘贴飞书文档链接时解析标题，替换成引用 chip；只处理草稿末尾、且本次新出现的链接。
- 引用按 `@名称 (飞书<类型> <标识>)` 序列化，模型拿到标题与飞书主键。
- 宿主侧 `/dsh-lark-mention-api` 只读路由：群名册、联系人、文档搜索、文档标题解析、lark-cli 状态。
- 设置页「飞书引用」分区：显示 lark-cli 安装/配置/登录状态，给出对应命令，支持一键复制与重新检测。
- 中英文文案，跟随界面语言。
