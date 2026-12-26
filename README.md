# pi-usage-footer

Pi 插件包：精简底部状态栏、提供 `/usage` 详细统计，并把每轮对话的 AI 过程（思考、中间文本、工具调用与结果）按两级折叠收拢。

## 包含的文件

| 文件 | 作用 |
| --- | --- |
| `extensions/usage-footer.ts` | 精简底部状态栏、`/usage` 详细统计、`/footer` 开关 |
| `extensions/process-fold.ts` | 整轮过程合并为 `▸ 思考`（两级折叠） |
| `extensions/thinking-fold.ts` | 运行中显示思考，开始输出后折叠思考 |
| `extensions/tool-fold.ts` | 工具完成后折叠为单行摘要（✓/✗ + 耗时） |
| `extensions/config.ts` | 读取 `usage-footer.json` 配置并提供默认值 |
| `tests/verify.mjs` | 自动化验证脚本（合成会话 + tmux，无模型调用） |

## 底部信息栏

```text
/EternoPax/idea                                    deepseek-v4.1-flash-eco • low
16.7 tok/s  42.1%
```

- 第 1 行：当前目录靠左（家目录显示为 `~`）；`模型 • 思考强度` 靠右
- 第 2 行：输出速度 + 上下文占比
  - 输出速度 = 最新一次模型调用的 `usage.output / durationMs`（包含首 token 等待与思考时间）
  - 上下文占比 >70% 显示 warning 色，>90% 显示 error 色
- 统计结果按 `sessionId / leafId / entryCount` 缓存，长会话下重绘不再全量扫描
- 输入/输出 token、缓存读写、缓存命中率、费用、上下文窗口等用 `/usage` 查看

### `/usage`

显示当前会话的详细统计：

- 输入 / 输出 token
- 缓存读 / 缓存写 token
- 缓存命中率（最新 assistant 响应：`cacheRead / (input + cacheRead + cacheWrite)`）
- 输出速度
- 累计费用
- 上下文占比 / 上下文窗口
- 当前模型与思考强度

### `/footer [on|off|toggle]`

- 不带参数或 `toggle`：切换自定义底部栏与 Pi 内置底部栏
- `on` / `off`：显式开启或关闭自定义底部栏

## 过程折叠（两级）

一轮对话最终显示：

```text
▸ 思考
已写入 /tmp/a.txt，并确认 echo hi 输出正常。
```

1. **整轮收拢**：运行期间思考、写入、命令输出等过程实时显示；`agent_settled` 后，本轮所有「思考 → 调用 → 思考 → 调用」合并为一个 `▸ 思考`，最终回答保持可见
2. **第一次点击 `▸ 思考`**：展开整轮过程列表（入口变为 `▾ 思考`），但各步骤本身仍折叠：
   - 思考显示为 `Thinking...`
   - 工具调用显示为单行摘要，例如 `write /tmp/a.txt (1 line) ✓ 15ms`、`$ echo hi ✓ 13ms`
3. **点击具体步骤**：点击 `Thinking...` 展开该条完整思考；点击工具摘要行展开完整参数与输出（`Ctrl+O` 仍可全局切换）
4. **收起后再展开**：会清除之前对单条思考/工具的展开状态，重新展开仍从折叠列表开始
5. **历史会话**：加载、`/tree` 切换分支后自动重新分组折叠

## 配置

默认读取 `$PI_USAGE_FOOTER_CONFIG`，否则读取 `$PI_CODING_AGENT_DIR/usage-footer.json`（默认 `~/.pi/agent/usage-footer.json`）。无需该文件，缺省值如下：

```json
{
  "footer": {
    "enabled": true,
    "showSpeed": true,
    "hideUnknownSpeed": true,
    "showContext": true,
    "showContextWindow": false
  },
  "processFold": {
    "enabled": true,
    "label": "思考",
    "twoLevel": true,
    "showCounts": false,
    "style": "dim"
  },
  "toolFold": {
    "enabled": true
  }
}
```

| 配置项 | 说明 |
| --- | --- |
| `footer.enabled` | 是否安装自定义底部栏（false 使用 Pi 内置栏） |
| `footer.showSpeed` | 第 2 行是否显示输出速度 |
| `footer.hideUnknownSpeed` | 尚无响应速度时是否隐藏占位（默认隐藏 `-- tok/s`） |
| `footer.showContext` | 第 2 行是否显示上下文占比 |
| `footer.showContextWindow` | 占比后是否附带上下文窗口，如 `42.1%/1.0M` |
| `processFold.enabled` | 是否启用整轮合并折叠 |
| `processFold.label` | 折叠入口文案，默认 `思考` |
| `processFold.twoLevel` | true：第一次展开显示折叠步骤；false：第一次展开直接看到完整内容 |
| `processFold.showCounts` | 入口是否显示本轮思考/调用次数，如 `▸ 思考 · 3 思考 / 2 调用` |
| `processFold.style` | 入口样式：`dim` / `bold` / `accent` / `none` |
| `toolFold.enabled` | 是否启用工具单行摘要渲染器 |

修改配置后执行 `/reload` 或新开会话生效。

## 稳健性说明

- `process-fold` 和 `thinking-fold` 依赖 Pi 导出的组件/模式方法，属于对内部实现的包装；已加入能力检测（缺少方法或类型时直接跳过）与全过程 `try/catch`，失败时退化为 Pi 原生渲染，不影响正常使用
- `/reload` 时恢复原始方法后再重新包装，不会叠加
- `tool-fold` 使用公开的 `pi.registerToolRenderer()`

## 安装

仅当前运行加载：

```bash
pi -e /EternoPax/idea/usage-footer
```

全局安装：

```bash
pi install /EternoPax/idea/usage-footer
```

安装或修改后，在 Pi 中输入 `/reload` 或新开会话生效。

## 目录结构

```text
usage-footer/
├── package.json
├── README.md
├── LICENSE
├── extensions/
│   ├── usage-footer.ts
│   ├── process-fold.ts
│   ├── thinking-fold.ts
│   ├── tool-fold.ts
│   └── config.ts
└── tests/
    └── verify.mjs
```

## 测试

```bash
node tests/verify.mjs
# 或 npm test
```

脚本依赖 `node`、`tmux`、`pi`，使用合成会话文件，不调用模型，覆盖：

- `/usage`、`/footer` 命令注册与输出
- 历史会话加载与普通/全屏 TUI 模式下的整轮折叠
- 并行工具调用、错误工具结果
- 两级展开、单条思考/工具展开、收起后状态重置
- `/tree` 分支切换后的重新分组
- 压缩摘要显示与 `Ctrl+O` 展开
- 配置项（文案/样式/计数/两级折叠/底栏字段）与 `/footer off/on`
