# pi-usage-footer

面向 Pi 的增强插件包，提供精简底部状态栏、`/usage` 用量与更新检查、多级过程折叠、本轮耗时记录，以及后台通知和启动更新提示隐藏。

当前版本：`0.8.0`

## 功能特性

- 自定义精简底部状态栏，支持 `/footer` 开关
- `/usage` 查看当前会话详细用量、git 分支与本轮/最近耗时
- `/usage update` 检查 Pi 本体与已安装插件更新
- `/usage config` 查看配置文件路径与当前生效配置
- 每次模型运行的思考、工具/命令执行统一折叠为 `▸ 思考`
- 过程折叠支持多级展开、交叉间隔、单项展开/收起与状态重置
- 支持 `!bash` 手动命令纳入折叠；默认不打断其他界面组件顺序
- 本轮耗时持久化到会话，`/reload` 与恢复会话后仍保留
- 隐藏 `[background-completion-batch]` 等后台完成通知（仍保留模型上下文）
- 隐藏 Pi 启动时的 `Update Available` / `Package Updates Available` 提示
- 蓝色系配色可配置，适配 truecolor / 256 色终端
- 统一原型补丁管理，支持 `/reload` 恢复与能力检测降级

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `extensions/usage-footer.ts` | 底部状态栏、`/usage`、`/usage update`、`/usage config`、`/footer`、耗时计时 |
| `extensions/updates.ts` | Pi 与插件更新检查（复用包管理器与 pi.dev 版本接口） |
| `extensions/process-fold.ts` | 过程多级折叠、分组与点击展开/收起 |
| `extensions/thinking-fold.ts` | 流式期间显示思考，输出开始后折叠思考 |
| `extensions/tool-fold.ts` | 工具/命令完成后折叠为单行摘要 |
| `extensions/background-completion.ts` | 隐藏指定自定义消息的界面渲染 |
| `extensions/hide-startup-update-notices.ts` | 隐藏启动更新提示 |
| `extensions/config.ts` | 读取 `usage-footer.json` 并提供默认值 |
| `extensions/palette.ts` | 可配置的蓝色系调色板与颜色渲染辅助 |
| `extensions/turn-metrics.ts` | 耗时格式化、读取与持久化辅助 |
| `extensions/patch.ts` | Pi 原型方法统一补丁与恢复工具 |
| `tests/verify.mjs` | 自动化验证脚本（合成会话 + tmux，无模型调用） |

## 底部状态栏

默认布局：

```text
/EternoPax/Thinking/pi-usage-footer        deepseek-v4.1-flash-eco • low
52.6 tok/s  40.3%  本轮耗时 12.3s
```

### 第 1 行

- 左侧：当前目录（家目录显示为 `~`）
  - 可选附加 git 分支，如 `(main)`
  - 可选附加会话名，如 `• 会话名`
- 右侧：`模型 • 思考强度`
- 宽度不足时优先保留完整目录，先截断右侧模型名称
- 全屏模式下：
  - 点击被截断的模型名称：展开/再次点击收起完整模型与思考强度
  - 点击被截断的目录：展开/再次点击收起完整目录（自动换行）

### 第 2 行

- 输出速度：最新一次模型调用的 `usage.output / durationMs`
- 上下文占比：超过 warning 阈值显示 warning 色，超过 error 阈值显示 error 色
- 本轮耗时：一轮输出结束后显示，例如 `本轮耗时 12.3s`

本轮耗时从模型运行开始计到 `agent_settled` 最终稳定，包含思考、工具/命令执行、重试、压缩与最终回答；同时持久化为会话自定义条目 `pi-usage-footer-turn-duration`，`/reload` 或恢复会话后仍可用于底部栏、折叠标题和 `/usage`。

## 命令

### `/usage`

显示当前会话详细统计：

- 当前目录与 git 分支（无仓库显示 `-`，分离 HEAD 显示 `detached`）
- 输入 / 输出 token
- 缓存读 / 缓存写 token
- 缓存命中率（最新 assistant 响应：`cacheRead / (input + cacheRead + cacheWrite)`）
- 输出速度
- 本轮耗时（最近一轮已完成运行，尚未完成时显示 `--`）
- 最近耗时（最近 5 轮摘要）
- 累计费用
- 上下文占比 / 上下文窗口
- 当前模型与思考强度

### `/usage update`

检查 Pi 本体与已安装插件更新：

- Pi 有新版本时显示当前版本与最新版本，并提示运行 `pi update`
- 已安装的 npm / git 插件有新版本时列出插件名，并提示运行 `pi update --extensions`
- 无更新时显示已是最新
- 遵循 `PI_OFFLINE`（跳过全部检查）与 `PI_SKIP_VERSION_CHECK`（仅跳过 Pi 本体检查）
- 仅展示检查结果，不自动执行更新

### `/usage config`

显示当前配置路径与生效中的完整 JSON 配置。

### `/footer [on|off|toggle]`

- 不带参数或 `toggle`：切换自定义底部栏与 Pi 内置底部栏
- `on` / `off`：显式开启或关闭自定义底部栏

## 过程折叠

每次模型运行最终显示：

```text
▸ 思考 · 12.3s
已写入 /tmp/a.txt，并确认 echo hi 输出正常。
```

### 第一级折叠

- 运行期间过程实时显示；`agent_settled` 后，本次运行全部「思考 → 调用 → 思考 → 调用」合并为一个 `▸ 思考`
- 最终回答保持可见；中间过程文本不会在展开时直接裸露
- `!bash` 手动命令、工具调用与其他界面组件按原顺序保留并纳入/绕过分组
- 折叠标题可选显示：
  - 本轮耗时：`▸ 思考 · 12.3s`
  - 次数统计：`▸ 思考 · 3 思考 / 2 调用`

### 第二级展开

点击 `▸ 思考` 展开过程列表（入口变为 `▾ 思考`），各项之间间隔一个空行，每项本身仍折叠：

- 思考显示为 `Thinking...`
- 命令/工具执行显示为单行摘要，例如：
  - `write /tmp/fake-a.txt (1 line) ✓ 15ms`
  - `$ echo hi ✓ 13ms`
  - `$ exit 1 ✗ 21ms`

### 第三级展开

- 点击 `Thinking...`：展开/收起该条完整思考
- 点击命令/工具摘要行：展开/收起完整参数与输出
- `Ctrl+O` 仍可全局切换展开状态
- 收起第一级后再次展开，会清除之前单项展开状态，重新从折叠列表开始

### 分组模式

- `processFold.grouping = "run"`（默认）：每次模型运行生成一个 `▸ 思考`
- `processFold.grouping = "message"`：同一用户消息段内的多次模型运行合并为一个 `▸ 思考`，所有最终回答仍保持可见

### 其他行为

- `processFold.twoLevel = false`：第一次点击直接展开完整思考和工具输出
- 历史会话加载、`/reload` 重载、`/tree` 切换分支后自动重新分组折叠
- 压缩摘要、分支摘要保持 Pi 原生渲染，可用 `Ctrl+O` 展开

## 隐藏通知

### 后台完成通知

`backgroundCompletion.hide`（默认 `true`）会隐藏 `backgroundCompletion.customTypes` 中列出的自定义消息（默认 `["background-completion-batch"]`）的界面渲染与外框：

- 消息仍保留在会话记录和模型上下文中
- 不影响后台任务回调、收据确认等逻辑

### 启动更新提示

`updates.hideStartupNotifications`（默认 `true`）：

- 隐藏启动时的 `Update Available` 与 `Package Updates Available`
- 需要检查更新时使用 `/usage update`

## 配色

过程折叠、思考标签与命令摘要使用区分明显的蓝色系，通过 Pi 主题层自动适配 truecolor / 256 色，并可在 `colors` 中覆盖：

| 用途 | 配置项 | 默认值 |
| --- | --- | --- |
| 第一级折叠 accent | `colors.groupHeader` | `#6fb6ff` |
| 折叠思考标签 | `colors.thinking` | `#91d9ff` |
| 命令/工具执行标题 | `colors.execution` | `#4d93e1` |
| 命令提示符 `$` / `PS>` | `colors.prompt` | `#2a71bd` |
| 路径、参数与详情强调 | `colors.accent` | `#6fb6ff` |
| 高亮 | `colors.highlight` | `#b4feff` |

## 配置

默认读取 `$PI_USAGE_FOOTER_CONFIG`，否则读取 `$PI_CODING_AGENT_DIR/usage-footer.json`（默认 `~/.pi/agent/usage-footer.json`）。配置文件可不存在，缺省值如下：

```json
{
  "footer": {
    "enabled": true,
    "showSpeed": true,
    "hideUnknownSpeed": true,
    "showContext": true,
    "showContextWindow": false,
    "showTurnDuration": true,
    "contextWarningPercent": 70,
    "contextErrorPercent": 90,
    "showGitBranch": false,
    "showSessionName": false
  },
  "processFold": {
    "enabled": true,
    "label": "思考",
    "twoLevel": true,
    "showCounts": false,
    "showDuration": true,
    "grouping": "run",
    "style": "dim"
  },
  "toolFold": {
    "enabled": true
  },
  "backgroundCompletion": {
    "hide": true,
    "customTypes": ["background-completion-batch"]
  },
  "updates": {
    "hideStartupNotifications": true
  },
  "colors": {
    "groupHeader": "#6fb6ff",
    "thinking": "#91d9ff",
    "execution": "#4d93e1",
    "prompt": "#2a71bd",
    "accent": "#6fb6ff",
    "highlight": "#b4feff"
  }
}
```

### 配置项说明

| 配置项 | 说明 |
| --- | --- |
| `footer.enabled` | 是否安装自定义底部栏（`false` 使用 Pi 内置栏） |
| `footer.showSpeed` | 第 2 行是否显示输出速度 |
| `footer.hideUnknownSpeed` | 尚无响应速度时是否隐藏 `-- tok/s` |
| `footer.showContext` | 第 2 行是否显示上下文占比 |
| `footer.showContextWindow` | 占比后是否附带上下文窗口，如 `42.1%/1.0M` |
| `footer.showTurnDuration` | 第 2 行结束后是否显示本轮耗时 |
| `footer.contextWarningPercent` | 上下文占比 warning 阈值，默认 `70` |
| `footer.contextErrorPercent` | 上下文占比 error 阈值，默认 `90` |
| `footer.showGitBranch` | 底部目录后是否附加 git 分支，默认 `false` |
| `footer.showSessionName` | 底部目录后是否附加会话名，默认 `false` |
| `processFold.enabled` | 是否启用过程折叠 |
| `processFold.label` | 第一级折叠入口文案，默认 `思考` |
| `processFold.twoLevel` | `true`：第一次展开显示折叠步骤；`false`：第一次展开直接看到完整内容 |
| `processFold.showCounts` | 入口是否显示次数，如 `▸ 思考 · 3 思考 / 2 调用` |
| `processFold.showDuration` | 入口是否显示本轮耗时，如 `▸ 思考 · 12.3s` |
| `processFold.grouping` | `run`：每次运行一个折叠；`message`：同一用户消息段内合并为一个折叠 |
| `processFold.style` | 入口样式：`dim` / `bold` / `accent` / `none` |
| `toolFold.enabled` | 是否启用工具/命令单行摘要渲染器 |
| `backgroundCompletion.hide` | 是否隐藏指定自定义消息的界面渲染 |
| `backgroundCompletion.customTypes` | 要隐藏的自定义消息类型列表 |
| `updates.hideStartupNotifications` | 是否隐藏启动更新提示 |
| `colors.*` | 过程折叠与命令摘要的可配置颜色 |

修改配置后执行 `/reload` 或新开会话生效。

## 安装与更新

仅当前运行加载：

```bash
pi -e /EternoPax/Thinking/pi-usage-footer
```

全局安装：

```bash
pi install /EternoPax/Thinking/pi-usage-footer
```

全局安装使用本地路径时，Pi 直接加载该目录而不复制副本；修改代码后执行 `/reload` 或新开会话生效。

## 稳健性与兼容性

- `process-fold`、`thinking-fold`、`background-completion` 和 `hide-startup-update-notices` 依赖 Pi 导出的组件/模式方法，属于对内部实现的受控包装
- 所有原型补丁统一通过 `extensions/patch.ts` 安装：逐方法能力检测、避免重复叠加、只恢复自己安装的补丁
- 全过程 `try/catch`，失败时退化为 Pi 原生渲染
- `/reload` 先恢复原方法再重新包装；`renderSessionEntries` 补丁保证重载后历史折叠不丢失
- `tool-fold` 使用公开的 `pi.registerToolRenderer()` 接口
- 自定义底部栏点击展开/收起依赖 TUI 全屏模式鼠标事件

## 目录结构

```text
pi-usage-footer/
├── package.json
├── README.md
├── LICENSE
├── extensions/
│   ├── usage-footer.ts
│   ├── updates.ts
│   ├── process-fold.ts
│   ├── thinking-fold.ts
│   ├── tool-fold.ts
│   ├── palette.ts
│   ├── turn-metrics.ts
│   ├── patch.ts
│   ├── background-completion.ts
│   ├── hide-startup-update-notices.ts
│   └── config.ts
└── tests/
    └── verify.mjs
```

## 测试

```bash
node tests/verify.mjs
# 或 npm test
```

依赖 `node`、`tmux`、`pi`，使用合成会话文件、不调用模型，覆盖：

- `/usage`（含本轮耗时/最近耗时）、`/usage update`、`/footer` 命令注册与输出
- 底部栏窄终端下保留完整目录、点击展开/收起模型名称与目录
- 耗时持久化与底部栏/折叠标题显示
- 后台完成通知默认隐藏及 `hide: false` 恢复显示
- 同一用户消息段内多次运行各自折叠及 `grouping="message"` 合并折叠
- 普通 / 全屏 TUI 模式下历史会话过程折叠
- 并行工具调用、错误结果、工具单行摘要
- 第一级展开、单项思考/工具展开/收起、收起后状态重置
- `/tree` 分支切换与 `/reload` 重载后的重新分组
- 压缩摘要显示与 `Ctrl+O` 展开
- 配置项（文案/样式/计数/twoLevel/分组/底栏字段/耗时开关）与 `/footer off/on`
