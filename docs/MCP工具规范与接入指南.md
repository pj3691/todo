# MCP 工具规范与接入指南

> 面向二次开发与接入方。工具定义的唯一来源是 `src/mcp/tools/`；工具清单与参数由 `npm run mcp:docs` 生成到 [MCP工具说明.md](./MCP工具说明.md)，本文不重复那 39 个工具的说明。
>
> 当前基线：**39 个工具 = 36 个常驻 + 3 个受开关控制**；只读 17 个、可写 22 个。角色可见性：`readonly` 17、`readwrite` 36、`admin` 39（含开关打开的 3 个）。数字会随代码变化，以 `src/mcp/tools/index.ts` 为准。

## 快速导览

| 我要做什么 | 看哪节 |
| --- | --- |
| 新增或修改一个 `gitstatus_*` 工具 | 第二章 |
| 把工具接到 Qoder / Claude Desktop 等外部客户端 | 第三章 |
| 把第三方 MCP 服务器的工具接进站内 AI 助手 | 第四章（当前未实现，含改造路径） |
| 查某个工具的参数与说明 | [MCP工具说明.md](./MCP工具说明.md) |

## 一、整体结构

```text
内置 AI 助手（/pages/chat.html）
        │ 登录态 JWT
        ▼
   ToolRegistry ──► api-client ──HTTP Bearer──► Express ──► SQLite
        ▲                                        ▲
外部 MCP 客户端 ──stdio──► src/mcp/main.ts ──────┘
（Qoder / Claude Desktop / Cursor）
```

- 两个宿主各自构造 `ToolRegistry`，注册的是同一份 `ToolDefinition`，不存在「MCP 有、助手没有」的第二套实现。
- 工具实现只通过 `ToolContext.api` 调 `/gitstatus/api`，**不直接访问数据库**。归属校验、共享权限、完成口径、审计全部沿用后端原有链路。
- `src/mcp/main.ts` 是一个 stdio 子进程，不监听端口；`src/chat.ts` 是站内 Express 路由的一部分。

## 二、工具定义规范

### 2.1 目录与职责

| 文件 | 职责 |
| --- | --- |
| `src/mcp/define-tool.ts` | `ToolDefinition`、`ToolContext`、`ToolRegistry`、`ROLE_LEVEL`、`ToolArgsError` |
| `src/mcp/schema.ts` | `ParamSpec` 参数表、`compileParameters`、`validateArgs`、`compactArgs` |
| `src/mcp/tools/*.ts` | 按域定义工具数组，一个域一个文件 |
| `src/mcp/tools/index.ts` | `allTools`（常驻）、`gatedTools`（开关控制）、`documentedTools`（文档用） |
| `src/mcp/server.ts` | MCP `tools/list` 与 `tools/call` 处理器 |
| `src/mcp/main.ts` | stdio 入口、环境变量、启动握手、按开关追加注册 |
| `src/mcp/api-client.ts` | 后端 HTTP 客户端（Bearer、超时、错误翻译） |
| `src/mcp/project-policy.ts` | 项目启停的开关、白名单、限流 |
| `src/mcp/gen-docs.ts` | 生成 [MCP工具说明.md](./MCP工具说明.md) |

### 2.2 命名与分组

统一格式：`gitstatus_<域>_<动作>`。

| 域 | 数量 | 说明 | 对应接口 |
| --- | --- | --- | --- |
| `whoami` | 1 | 当前账号与角色 | `/gitstatus/api/auth/me` |
| `now` | 1 | 本地时间，不访问接口 | — |
| `todo` | 9 | 待办增删改查、完成、重开、提醒 | `/gitstatus/api/todos` |
| `category` | 4 | 分类树 | `/gitstatus/api/todo-categories` |
| `tag` | 4 | 标签 | `/gitstatus/api/todo-tags` |
| `share` | 1 | 共享关系查询 | `/gitstatus/api/todo-shares` |
| `today` | 1 | 今日汇总 | `/gitstatus/api/todo-widget/summary` |
| `memo` | 9 | 备忘录与分组 | `/gitstatus/api/memos`、`/memos/folders` |
| `project` | 5 | 项目列表、文件夹、日志、资源占用 | `/gitstatus/api/projects` |
| `port` | 1 | 端口占用查询 | `/gitstatus/api/projects/ports/:port` |
| `project`（启停） | 3 | start / stop / restart，受开关控制 | `/gitstatus/api/projects/:id/*` |

约定：

- 动作词优先复用现有集合：`list` / `get` / `create` / `update` / `delete` / `complete` / `reopen` / `set_reminder` / `clear_reminder` / `start` / `stop` / `restart` / `lookup` / `summary`。
- **工具名一旦发布就不要再改**。外部客户端会缓存 `tools/list`，改名等同于破坏性变更。
- 名字必须全局唯一：`ToolRegistry.add` 遇到重名会直接抛 `duplicate tool name`。
- 名称只使用小写字母、数字、下划线，长度控制在 64 字符以内（内置助手会把名字直接作为 OpenAI function name）。

### 2.3 ToolDefinition 字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | `string` | 全局唯一，见 2.2 |
| `title` | `string` | 中文短标题，用于工具调用卡片与助手设置面板 |
| `description` | `string` | 给模型看的自然语言说明，写法见 2.5 |
| `readOnly` | `boolean` | `true` 时 MCP 注解 `readOnlyHint: true`，否则 `destructiveHint: true` |
| `requiredRole` | `readonly` / `readwrite` / `admin` | 最低可调用角色，低于它的账号在 `tools/list` 里看不到 |
| `parameters` | `Record<string, unknown>` | 已编译的对象型 JSON Schema；动态工具也可以直接给标准 schema |
| `run` | `(ctx, args) => Promise<ToolOutcome>` | 真正执行；抛错由宿主转换成工具错误 |

`run` 的返回：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `text` | `string` | 必需，模型读到的内容 |
| `structured` | `unknown` | 可选；只有普通对象才会作为 MCP `structuredContent` 返回 |

实现纪律：

- 预期内的失败直接 `throw new Error("...")`，由 `server.ts` 转成 `isError: true` 的工具结果；**不要让进程退出，也不要抛协议级错误**。
- 只通过 `ctx.api` 访问后端，不在工具里另开数据库连接。
- MCP 进程的 `stdout` 是协议通道，工具里不要 `console.log`；需要日志时走 `stderr`（`main.ts` 的 `log`）。

### 2.4 参数 DSL

参数只写一份属性表，`compileParameters` 同时生成 `inputSchema` 和校验依据，避免「schema 与校验漂移」。

| 字段 | 说明 |
| --- | --- |
| `type` | `string` / `number` / `integer` / `boolean` / `string[]` / `integer[]` |
| `description` | 参数语义，会原样进入 `inputSchema` |
| `required` | 是否必填；`undefined`、`null`、空字符串都按缺失处理 |
| `enum` | 仅 `string` 生效，限定可选值 |
| `nullable` | 允许显式传 `null`，编译为 `type: [原类型, "null"]`；只建议用在可选参数上 |

编译结果示例：

```json
{
  "type": "object",
  "properties": {
    "id": { "type": "integer", "description": "要启动的项目 id" }
  },
  "required": ["id"],
  "additionalProperties": false
}
```

校验范围：

- 只校验必填、类型、枚举这类模型最容易犯的错。业务约束（归属、共享、状态机）交给后端接口，MCP 层不复制第二套规则。
- 当前 DSL 不支持嵌套对象、对象数组、`min` / `max` / `pattern` 等约束。确实需要时，扩展 `schema.ts` 并让编译与校验同时支持，**不要**绕过 DSL 直接传未经校验的 JSON。
- 列表类工具应在参数里提供 `limit` 并在实现里夹取上限，避免一次把全部数据灌进上下文。

### 2.5 描述怎么写

`description` 就是运行时文档，模型只靠它决定「用不用、怎么填、什么时候停」。每条至少回答三件事：

1. **什么时候用**：例如「用户要把笔记保存下来时」；
2. **参数语义**：例如「`folder` 必须已存在，留空表示未分组」；
3. **边界与失败后的下一步**：例如「只接受项目 id，不能指定或修改命令内容」「分组不存在时先调用 `gitstatus_memo_folder_create`」。

现有示例：

- `gitstatus_project_start`：明确写了「传入的只有项目 id，不能指定或修改命令内容」，并说明需要开关与管理员。
- `gitstatus_memo_create`：明确写了 `folder` 必须已存在，并提示用列表工具查看现有分组。

写作要求：

- 用中文，短句，直接说结论；不要写「详见文档」这类模型打不开的引用。
- 写操作要说明影响范围；不可逆操作要明确「删除后无法恢复」。
- 不要把内部实现细节（表名、SQL、堆栈）写进描述。
- 描述变更会直接影响模型行为，改完要重新做一轮调用测试。

### 2.6 结果怎么返回

- `text` 面向模型：一行一条、中文摘要、带 `#id` 与标题；列表先给「共 N 条，显示 M 条」再逐条列。
- `structured` 面向程序：保留后端原始 DTO，便于客户端二次处理；不要为了精简把结构化数据删掉。
- 统一用 `src/mcp/tools/format.ts` 里的 `todoLine` / `todoDetail` / `categoryLine` / `tagLine` / `shareLine` 做投影，别在每个工具里重复拼字符串。
- **MCP 通道不会统一截断结果**，工具必须自己控制体积：列表提供 `limit`，长正文按需截断（如 `gitstatus_memo_get` 在 12000 字处截断并给出提示）。内置助手会在 8000 字处再截一次，但外部客户端没有这层保护。
- 错误信息要可执行：告诉模型「下一步该调哪个工具」或「需要用户先做什么」，而不是只回一个 HTTP 状态码。

### 2.7 角色、开关与每用户工具选择

角色等级：

| 角色 | 等级 | 能看到的工具 |
| --- | --- | --- |
| `readonly` | 1 | 只读工具 |
| `readwrite` | 2 | 只读 + 普通写工具 |
| `admin` | 3 | 全部，含项目启停 |

- `ToolRegistry.visible(role)` 按等级过滤并按名字排序；无权使用的工具**不会出现在 `tools/list` 里**，而不是调用时才报错。
- 项目启停三件套不在 `allTools` 里，而是放在 `gatedTools`：只有 `config/config.json` 的 `agent.projectControl` 为 `true`（或进程设置了 `GITSTATUS_AGENT_PROJECT_CONTROL=1`）才会注册；最低角色 `admin`；还受 `allowedProjectIds` 白名单与每项目每分钟限流（默认 3 次）约束。
- 内置助手另有「每用户工具开关」：`chat_tool_prefs` 表只存**关闭清单**，默认全开；`GET/PUT /chat/tools` 读写，`PUT` 只接受当前角色可见的工具名；发消息时 `buildOpenAiTools` 过滤一次，执行侧再用 `enabledToolNames` 拦一次。**该开关只影响内置助手，不影响 MCP 通道。**

### 2.8 两个通道的差异

| 维度 | 内置助手（web） | 外部 MCP 客户端 |
| --- | --- | --- |
| 入口 | `src/chat.ts` 的 `/chat/*` 路由 | `src/mcp/main.ts`，stdio |
| 鉴权 | 页面登录 JWT，复用发起者 token | `gsk_` API 密钥 |
| 角色来源 | 每次请求按数据库当前角色 | 启动时 `/auth/me` 取一次；`tools/list` 在进程内固定，改角色后需重启客户端进程刷新 |
| 工具集 | 每次发消息按角色 + 用户开关重建 | 进程启动时注册；只读模式与开关决定 |
| 人工确认 | 项目启停会弹窗，展示命令原文 | 无确认；靠「默认关闭 + 管理员 + 白名单」 |
| 对话附件 | `attachmentBridge`，可把附件绑到待办 | 无；传 `attachmentIds` 会报错并提示只能在助手页使用 |
| 每用户工具开关 | 生效 | 不生效 |
| 审计 | `logInfo('[chat][audit] ...')` | `stderr` 的 `[audit] ...` |
| 结果截断 | 8000 字 | 不截断，工具自己控制 |

> 角色变更的准确口径：后端每次请求都按数据库里的当前角色与账号状态校验，所以降权、禁用会立即影响调用；但 MCP 进程的 `tools/list` 是启动时的快照，想让工具列表也变化，需要重启对应的 MCP 客户端进程。

### 2.9 新增工具检查清单

1. 新建 `src/mcp/tools/<域>.ts`，导出一个 `ToolDefinition[]`；一个域一个文件。
2. 用 `defineTool` 声明 `name` / `title` / `description` / `readOnly` / `requiredRole` / `parameters`。
3. `run` 里只用 `ctx.api`；写操作先查后写，确认目标 id 与标题；结果用 `format.ts` 投影。
4. 在 `src/mcp/tools/index.ts` 挂到 `allTools`；需要显式开启的放 `gatedTools`，并同步 `gen-docs.ts` 的 `GATED_TOOL_NAMES`。
5. 角色从紧：读接口用 `readonly`，普通写用 `readwrite`，影响进程或不可逆的操作才用 `admin`。
6. 描述写清「何时用、参数语义、边界与失败后的下一步」；结果控制体积。
7. 跑 `npm run mcp:docs`，确认清单、参数表、角色可见性总表都更新。
8. 如果新增了域：更新 `gen-docs.ts` 的 `GROUP_ORDER` / `GROUP_LABEL` / `GROUP_ENDPOINT`；更新 `chat.js` 的 `toolGroupOf` 与分组顺序；必要时在 `chat.ts` 的 `SYSTEM_PROMPT` 里补一句能力说明。
9. 用三种角色分别看一次 `tools/list`，再各调用一次成功路径与失败路径。

## 三、把工具暴露给外部 MCP 客户端

这一节讲 **GitStatus 作为 MCP 服务端**：Qoder、Claude Desktop、Cursor 等客户端如何发现并调用 `gitstatus_*` 工具。

### 3.1 传输方式

- 只支持 **stdio**：客户端拉起 `src/mcp/main.ts` 子进程，通过 `stdin/stdout` 走 MCP JSON-RPC。
- 不监听端口，也没有内置的 HTTP/SSE 入口；stdio 只适合客户端与后端在同一台机器上运行的场景。要从另一台机器访问，请在该机器部署本项目后本地运行 MCP 进程。
- `stdout` 只放协议消息；所有日志走 `stderr`。这是接入时最容易踩的坑：任何调试 `console.log` 都会让客户端解析失败。

开发时手动启动：

```powershell
# 在项目根目录，先准备环境变量
$env:GITSTATUS_API_KEY = "gsk_你的密钥"
npm run mcp
```

正常使用时由 MCP 客户端负责拉起，不需要手动跑。

### 3.2 客户端配置

通用形态（不同客户端只是配置文件位置和顶层键名不同）：

```json
{
  "mcpServers": {
    "gitstatus": {
      "command": "node",
      "args": ["node_modules/tsx/dist/cli.mjs", "src/mcp/main.ts"],
      "cwd": "<项目根目录>",
      "env": {
        "GITSTATUS_API_URL": "http://127.0.0.1:30012",
        "GITSTATUS_API_KEY": "gsk_你的密钥"
      }
    }
  }
}
```

说明：

- 用 `node` + `node_modules/tsx/dist/cli.mjs`，不要用 `npx tsx`：Windows 上 `.cmd` 的 PATH 解析经常失败。
- `cwd` 必须是项目根目录：`args` 里的 `src/mcp/main.ts`、默认的 `config/config.json` 都相对于它解析。
- Claude Desktop 的 Windows 配置在 `%APPDATA%\Claude\claude_desktop_config.json`；Qoder、Cursor 等在各自的 MCP 设置里填同样结构的 stdio 服务器。
- API 密钥在 GitStatus 账号页创建，形如 `gsk_...`，只在创建时显示一次；一个客户端一把钥匙，便于单独吊销。
- 启动前后端必须已经跑起来（默认 `http://127.0.0.1:30012`）。

### 3.3 环境变量

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `GITSTATUS_API_KEY` | 是 | 账号页创建的 `gsk_` 密钥 |
| `GITSTATUS_API_URL` | 否 | 后端地址，默认 `http://127.0.0.1:30012` |
| `GITSTATUS_MCP_TIMEOUT_MS` | 否 | 单次后端调用超时，默认 20000 毫秒 |
| `GITSTATUS_MCP_READONLY` | 否 | 设为 `1` 时只注册只读工具，进一步收窄权限 |
| `GITSTATUS_AGENT_PROJECT_CONTROL` | 否 | 设为 `1` 时为本客户端单独开启项目启停，覆盖 `config.json` |
| `GITSTATUS_AGENT_ALLOWED_PROJECT_IDS` | 否 | 逗号分隔的项目白名单，只放行列出的 id |
| `GITSTATUS_AGENT_MAX_ACTIONS_PER_MINUTE` | 否 | 每项目每分钟动作次数上限，默认 3，夹在 1–20 |
| `GITSTATUS_CONFIG_PATH` | 否 | 配置文件路径，默认 `./config/config.json`（相对 cwd） |

### 3.4 启动握手

1. 读取环境变量；缺少 `GITSTATUS_API_KEY` 时直接退出，并在 `stderr` 说明原因。
2. 调用 `/gitstatus/api/auth/me` 验证密钥、取出用户名与角色；失败同样退出，避免客户端拿到一屏必然失败的工具。
3. 按 `GITSTATUS_MCP_READONLY` 过滤只读工具，再按 `agent.projectControl` 决定是否追加启停工具。
4. 创建 MCP `Server`，只声明 `tools` 能力，通过 `StdioServerTransport` 连接。

启动成功后 `stderr` 会有一行摘要，排查时先看它：

```text
[gitstatus-mcp] 已连接 http://127.0.0.1:30012 · 账号 alice · 角色 readwrite · 36/36 个工具可用 · 项目启停 disabled
```

### 3.5 tools/list 返回什么

服务端只返回当前角色可见的工具，字段包括：

- `name`：`gitstatus_*`；
- `title`：中文短标题；
- `description`：给模型的说明；
- `inputSchema`：由参数 DSL 编译出的对象型 JSON Schema，`additionalProperties: false`；
- `annotations.readOnlyHint`：是否只读；
- `annotations.destructiveHint`：非只读工具为 `true`，让客户端在调用前有机会提示用户。

工具按名称排序。只读账号看不到任何写工具；`readwrite` 看不到项目启停；开关关闭时启停工具完全不存在，而不是调用时报错。

### 3.6 tools/call 的语义

- `params.arguments` 必须是对象；不是对象时按空对象处理。
- `defineTool` 会按同一份参数表校验必填、类型与枚举，不合法返回 `isError: true` 的文本结果。
- 工具不存在与「存在但当前角色无权」会给出不同的错误文案，便于排查：前者是「未知工具」，后者是「当前账号角色（xxx）无权调用工具 xxx」。
- 成功时返回 `content: [{ type: "text", text }]`，如果 `structured` 是普通对象，再附带 `structuredContent`。
- 执行中的异常会转成 `isError: true`，不会让 MCP 请求变成协议错误；客户端应把这段文本交给模型或展示给用户。

### 3.7 只读模式与项目启停

**只读模式**：`GITSTATUS_MCP_READONLY=1` 时只注册 `readOnly: true` 的工具，启停工具也不会追加。适合给只读账号或不太信任的客户端再上一道锁。

**项目启停**（`gitstatus_project_start/stop/restart`）：

1. 开关：`config/config.json` 的 `agent.projectControl` 为 `true`，或本进程设置 `GITSTATUS_AGENT_PROJECT_CONTROL=1`；两者都没有就是关闭。
2. 角色：最低 `admin`，`readwrite` 即使开关打开也看不到。
3. 白名单：`agent.allowedProjectIds` 或 `GITSTATUS_AGENT_ALLOWED_PROJECT_IDS`，空数组表示不限制。
4. 限流：每项目每分钟最多 `maxActionsPerMinute` 次，防模型陷入「重启 → 看日志 → 再重启」。
5. 审计：每次调用写一条 `[audit]` 到 `stderr`，包含通道 `mcp`、项目、命令、结果与耗时。

MCP 通道**没有人工确认**，所以真正的护栏是「默认关闭 + 管理员 + 白名单 + 限流」。内置助手在页面上还会弹一次确认，展示将要执行的命令原文。

> 代码在配置缺失或格式错误时按关闭处理；本仓库的 `config/config.json` 目前把 `projectControl` 设为 `true`，其他部署以各自的配置为准。

### 3.8 安全边界

- MCP 服务不直接访问数据库，只是 `/gitstatus/api` 的普通客户端；归属、共享、状态、角色全部由后端校验。
- 密钥按账号签发：能调用什么，最终取决于密钥所属账号的角色与数据权限。不同客户端用不同密钥，泄露时只吊销一把。
- 不提供命令执行、端口 kill、项目配置写入；项目启停只接受项目 id，命令原文永远来自数据库里已有的配置。
- 项目启停默认关闭；打开后也只对 `admin` 生效，并受白名单与限流约束。
- 不要把密钥写进仓库或截图；客户端配置里的 `env` 属于本机敏感文件，注意权限。
- 给外部模型的数据可能被 prompt injection 影响；不信任的客户端优先给只读密钥，必要时再开 `GITSTATUS_MCP_READONLY=1`。

### 3.9 排错

| 现象 | 常见原因 | 处理 |
| --- | --- | --- |
| 客户端启动即失败，`stderr` 提示缺少 `GITSTATUS_API_KEY` | 没配环境变量 | 在客户端配置的 `env` 里补 `gsk_` 密钥 |
| `无法使用该密钥访问 ...` | 后端没启动、地址不对、密钥无效或过期 | 先访问 `/gitstatus/api` 确认后端；账号页重建密钥 |
| 工具列表为空或比预期少 | 角色不够、开了只读模式、开关没开 | 看启动摘要里的角色与工具数；检查 `agent.projectControl` 与 `GITSTATUS_MCP_READONLY` |
| 看不到项目启停 | 开关关闭、角色不是 `admin`、只读模式 | 按 3.7 逐项检查；改完重启客户端进程 |
| 改角色后工具列表没变 | `tools/list` 是启动快照 | 重启 MCP 客户端进程；后端调用权限已经实时生效 |
| 客户端解析失败 | 有代码往 `stdout` 写了日志 | 工具与入口里的日志全部改走 `stderr` |
| 改了 `config.json` 不生效 | `cwd` 不对，读到了别的 `config.json`；或被环境变量覆盖 | 设置 `GITSTATUS_CONFIG_PATH` 为绝对路径；检查环境变量优先级 |
| 调用超时 | 后端接口慢或默认 20 秒不够 | 调大 `GITSTATUS_MCP_TIMEOUT_MS`；先确认接口本身耗时 |

### 3.10 接入验证清单

1. 启动摘要显示已连接、账号与角色正确、工具数符合预期。
2. 客户端 `tools/list` 能看到 `gitstatus_whoami`，调用返回当前账号。
3. 用只读账号确认看不到任何写工具；用 `readwrite` 确认看不到项目启停。
4. 开关打开且角色为 `admin` 时能看到三个启停工具；关闭开关后重启，工具消失。
5. 调用一个不存在的工具，返回「未知工具」；用低权限账号调用写工具名，返回「无权调用」。
6. 账号页的密钥「最后使用时间」有更新，说明请求确实走了 API 密钥链路。

## 四、把外部 MCP 工具接入内置助手（当前未实现）

这一节讲相反方向：**内置助手作为 MCP 客户端**，把第三方 MCP 服务器的工具接进 `/pages/chat.html`。先给结论：当前代码没有这个能力，下面给出差距、建议结构和改造路径。

### 4.1 现状

- `src/chat.ts` 目前只注册内置工具：`registry.add(...allTools)`，再按 `agent.projectControl` 追加 `gatedTools`。没有读取任何「外部 MCP 服务器」配置。
- 代码里没有 `Client`、`StdioClientTransport`、`listTools`、`callTool` 等客户端侧调用；`/chat/tools` 返回的也只是 `gitstatus_*`。
- `@modelcontextprotocol/sdk` 已经是项目依赖，同时包含服务端与客户端类，所以实现基础是现成的，缺的是配置、适配器与生命周期管理。
- 结论：外部 MCP 服务器的工具目前**不能**出现在助手页，也无法通过设置面板勾选；要接入必须改代码。

### 4.2 目标结构

```text
config/config.json（管理员本地配置）
        │ mcp.servers
        ▼
ExternalMcpManager ── Client + StdioClientTransport ──► 外部 MCP 服务器进程
        │ listTools / callTool
        ▼
RemoteToolAdapter → ToolDefinition（带前缀）
        ▼
ToolRegistry（与 gitstatus_* 同一个） → buildOpenAiTools → 模型
        ▲
chat_tool_prefs / 工具选择面板（自动包含）
```

原则：

- 外部工具与内置工具进入**同一个** `ToolRegistry`，这样角色过滤、每用户开关、`/chat/tools`、`/chat/config` 统计都不用另写一套。
- 连接失败的外部服务器只记日志并跳过，不注册「必然失败」的工具；聊天主流程不能被它拖垮。
- 外部工具的 `name` 必须加前缀，避免与 `gitstatus_*` 或其他服务器冲突。

### 4.3 配置草案（尚不生效）

建议放在 `config/config.json`（管理员本地文件，不通过 Web 界面编辑）：

```json
{
  "mcp": {
    "servers": {
      "filesystem": {
        "enabled": false,
        "command": "node",
        "args": ["D:/path/to/server.js", "D:/data"],
        "cwd": ".",
        "env": {},
        "readOnly": true,
        "requiredRole": "readonly",
        "prefix": "ext_fs",
        "timeoutMs": 20000
      }
    }
  }
}
```

字段建议：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `false` | 默认不启用：外部服务器是任意本地进程，必须显式打开 |
| `command` / `args` | — | 启动命令；不要做 shell 拼接，直接按数组传给 `spawn` |
| `cwd` | 项目根目录 | 外部服务器的工作目录 |
| `env` | `{}` | 只传显式列出的变量；**默认不要注入 `GITSTATUS_API_KEY`** |
| `readOnly` | `true` | 为 `true` 时只适配远端标了只读的工具，写工具一律不注册 |
| `requiredRole` | `readOnly` 为 `readonly`，否则 `readwrite` | 外部工具在助手里的最低角色；只读服务器可降到 `readonly` |
| `prefix` | `ext_<serverKey>` | 工具名前缀，必须符合 2.2 的字符限制 |
| `timeoutMs` | `20000` | 单次 `callTool` 超时 |

> 这段配置目前不会被任何代码读取，只是推荐结构；实现时需要同时补配置解析、校验与文档。

### 4.4 适配规则

| 项 | 规则 |
| --- | --- |
| 连接 | `new Client({ name: "gitstatus-chat", version: "1.0.0" })` + `StdioClientTransport`，`initialize` 后 `listTools` |
| 工具名 | `${prefix}_${remoteName}`，统一转小写，非法字符替换为 `_`，截到 64 字符；重名加序号并记日志 |
| 反向映射 | 保存 `prefixedName -> { serverKey, remoteName }`，`run` 里用远端原名调用 |
| `title` | 远端 `title` 优先，否则用远端 `name`；可加 `[外部/<serverKey>]` 前缀便于识别 |
| `description` | 保留远端描述并加服务器标识；把它当**不可信输入**，启用前人工审阅 |
| `readOnly` | 服务器 `readOnly: true` 时只接收 `annotations.readOnlyHint === true` 的工具；否则远端注解优先 |
| `requiredRole` | 取配置值；写工具默认不低于 `readwrite`，危险服务器可要求 `admin` |
| `parameters` | 直接使用远端 `inputSchema`；缺失时给空对象 schema。注意 OpenAI function calling 只支持 JSON Schema 的常用子集 |
| `run` | `client.callTool({ name: remoteName, arguments: args })`；把 `content` 里的 `text` 拼接为文本，图片/资源转成占位说明，`structuredContent` 原样带回 |
| 错误 | 超时、进程退出、远端 `isError` 统一转成中文 `Error`，带上服务器名与工具名，不要让异常冒泡成 500 |
| 工具变更 | 监听 `list_changed` 或启动时一次性拉取；MVP 可以只支持「重启助手进程后刷新」 |
| 生命周期 | 启动时连接，进程退出时 `close`；失败按指数退避重连，重连期间该服务器工具暂时不可见 |

适配器骨架（示意，按实际 SDK 版本调整）：

```ts
const remoteTool: ToolDefinition = {
  name: prefixedName,
  title: tool.title ?? tool.name,
  description: `[外部/${serverKey}] ${tool.description ?? ""}`,
  readOnly: server.readOnly || tool.annotations?.readOnlyHint === true,
  requiredRole: server.requiredRole,
  parameters: tool.inputSchema ?? { type: "object", properties: {} },
  async run(_ctx, args) {
    const result = await client.callTool({ name: tool.name, arguments: args });
    return {
      text: flattenText(result.content),
      structured: isPlainObject(result.structuredContent)
        ? result.structuredContent
        : undefined,
    };
  },
};
```

### 4.5 需要改动的文件

| 文件 | 改动 |
| --- | --- |
| `src/mcp/external-client.ts` | 新增：配置解析、连接管理、`RemoteToolAdapter`、结果扁平化 |
| `src/chat.ts` | 在注册完 `allTools` / `gatedTools` 后，异步连接外部服务器并 `registry.add(...)`；`SYSTEM_PROMPT` 补一句「外部工具的使用边界」 |
| `src/mcp/tools/index.ts` | 不需要把外部工具写进静态数组；保持 `allTools` 只放内置工具 |
| `src/pages/assets/js/chat.js` | `toolGroupOf` 增加外部工具分组（按前缀或服务器名），并加入分组顺序 |
| `config/config.json` | 增加 `mcp.servers` 段与默认值 |
| `docs/AI助手说明.md` | 补外部工具的启用、权限与风险说明 |
| `docs/后端API说明.md` | 若新增 `/chat/tools` 的外部工具字段或统计口径，需要同步 |

实现提示：

- `registerChatFeature` 目前是同步函数；外部连接是异步的。可以改成启动时异步初始化，或在 `ToolDefinition.run` 里做懒连接，但 `tools/list` 的元数据必须提前拿到，推荐「启动时连接 + 失败跳过 + 定时重试」。
- `ToolContext.api` 是内置工具的必需项；外部工具不需要它，适配器忽略即可。
- 外部工具会进入 `registry.size`，所以 `/chat/config` 的 `total` / `visible` / `writable` / `disabled` 会自动把它们算进去。
- 每用户开关存的是工具名，前缀名天然兼容 `chat_tool_prefs`；`PUT /chat/tools` 的已知集合也会自动包含外部工具。
- 如果外部写工具需要人工确认，当前 `ConfirmRequest` 是为项目启停设计的；要么扩展成通用确认结构，要么第一版只接只读外部工具。

### 4.6 安全与验收

外部 MCP 服务器本质上是**以当前用户权限运行的任意本地进程**，风险远高于内置工具：

- 只允许管理员通过本地 `config.json` 配置；不要做成 Web 设置项，也不要让普通账号改。
- 默认 `enabled: false`、`readOnly: true`；写工具要显式打开，并单独评估是否需要人工确认。
- 不要默认把 `GITSTATUS_API_KEY` 注入外部服务器环境；否则它可以直接以该账号身份调后端。
- 固定命令与版本，避免 `npx -y` 每次拉最新包；能容器化或独立系统账号运行更好。
- 远端工具描述可能包含 prompt injection 或误导性指令，启用前人工审阅；来源不明的服务器不要接。
- 每次调用写审计：服务器、工具、参数摘要、耗时、结果；输出按内置助手的 8000 字上限再截一次。
- 超时、错误隔离、并发上限、重连退避都要有，避免一个坏服务器拖垮整个助手。

验收清单：

1. 配置 `enabled: false` 时，助手工具列表与现在完全一致。
2. 打开一个只读服务器后，工具出现在设置面板；关闭 `chat_tool_prefs` 中的条目后，模型上下文里消失，执行侧也会拒绝。
3. 外部服务器启动失败时，助手仍能正常聊天，日志有明确原因。
4. 外部工具名与 `gitstatus_*` 不冲突；冲突时跳过并记录。
5. 低角色账号看不到高权限外部工具。
6. 调用超时、远端报错、进程退出都能变成可读的工具错误。
7. `GITSTATUS_API_KEY` 没有出现在外部服务器的环境变量里。
8. 重启助手进程后，外部工具能重新连上，且没有残留子进程。

### 4.7 与第三章的关系

- 第三章是 **GitStatus 对外提供工具**（inbound）；第四章是 **GitStatus 消费外部工具**（outbound）。
- 两者互不依赖，可以同时存在；密钥、开关、审计各自独立，不要混用同一套授权。
- 在第四章落地前，站内助手能用的仍然只有 `gitstatus_*` 工具（最多 39 个，受开关与角色限制）。

## 五、工具域一览

| 域 | 工具数 | 只读 / 可写 | 最低角色 | 说明 |
| --- | --- | --- | --- | --- |
| 账号 | 1 | 1 / 0 | `readonly` | `whoami` |
| 时间 | 1 | 1 / 0 | `readonly` | `now` |
| 待办 | 9 | 2 / 7 | `readonly` 读、`readwrite` 写 | 列表、详情、增删改、完成、重开、提醒 |
| 分类 | 4 | 1 / 3 | `readonly` 读、`readwrite` 写 | 分类树 |
| 标签 | 4 | 1 / 3 | `readonly` 读、`readwrite` 写 | 标签 |
| 共享 | 1 | 1 / 0 | `readonly` | 共享关系 |
| 汇总 | 1 | 1 / 0 | `readonly` | 今日待办 |
| 备忘录 | 9 | 3 / 6 | `readonly` 读、`readwrite` 写 | 备忘录与分组 |
| 项目 | 5 | 5 / 0 | `readonly` | 列表、文件夹、日志、资源占用 |
| 端口 | 1 | 1 / 0 | `readonly` | 端口占用 |
| 项目启停 | 3 | 0 / 3 | `admin` | 受 `agent.projectControl` 控制 |

> `MCP工具说明.md` 把启停三件套与项目查询合并为「项目」分组，所以那里显示 8 个；本表按是否受开关控制拆成两行。

### 角色可见性总表

| 角色 | 可见工具 | 可写 | 只读 |
| --- | --- | --- | --- |
| `readonly` | 17 | 0 | 17 |
| `readwrite` | 36 | 19 | 17 |
| `admin`（开关打开） | 39 | 22 | 17 |
| `admin`（开关关闭） | 36 | 19 | 17 |

完整的工具名、参数与描述见 [MCP工具说明.md](./MCP工具说明.md)；该文件的清单部分由 `npm run mcp:docs` 生成，改完工具定义后重跑即可同步。

## 六、维护与兼容性

- **工具清单同步**：改完 `src/mcp/tools/` 后执行 `npm run mcp:docs`；新增域时先在 `gen-docs.ts` 里补 `GROUP_ORDER` / `GROUP_LABEL` / `GROUP_ENDPOINT`，否则会落到「其他」分组。
- **名称稳定**：工具名是外部客户端与历史对话的契约，发布后不要重命名；需要替代时新增工具并保留旧的只读过渡期。
- **参数兼容**：新增可选参数是安全的；新增必填参数、删除参数、改类型、收紧枚举都属于破坏性变更，要评估客户端与模型提示词的兼容性。
- **角色变化**：提高 `requiredRole` 会让一部分账号突然看不到工具；降低则扩大权限范围，都要在变更说明里写清楚。
- **描述变更**：会直接影响模型选工具与填参，改完至少回归一次典型问法。
- **服务版本**：MCP `Server` 当前上报 `gitstatus / 1.0.0`；协议版本由 SDK 协商。发生破坏性工具变更时建议同步提升版本号。

## 七、相关文档

- [MCP工具说明.md](./MCP工具说明.md)：连接配置、环境变量、39 个工具的清单与参数表。
- [AI助手说明.md](./AI助手说明.md)：内置助手的模型配置、界面、工具权限与已知限制。
- [AI能力边界与安全约定.md](./AI能力边界与安全约定.md)：为什么默认不开放命令执行、项目启停的开放条件与残余风险。
- [后端API说明.md](./后端API说明.md)：工具最终调用的 HTTP 接口字段与权限。
- [README.md](./README.md)：文档索引与阅读路径。
