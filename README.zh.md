---
description: "dsh 0.4 的角色预设、模型池与统一快速角色：按角色委派、能力规则、主会话回退与功能绑定。"
---

# @snnh/dsh-role-config

[English](README.md) | 中文

## 概览

面向 DeepSeek Harness 0.4（已针对 0.4.0-rc.1 开发并测试）的 dsh bundle，提供角色预设、模型池、路由规则、主会话回退、功能绑定与统一快速角色：

- **角色预设。** 模型按配置的角色 id 委派，由操作者的规则决定模型。每个角色带 `id`、`label`、可选的模型可读 `description`、优先级 `chain` 以及有序的 `rules`。模型永远不知道实际服务的是哪个成员。
- **模型池。** 模型可以直接用 `provider` + `model` 点名的模型，每项带操作者写的 `description`，以及可选的 `label`、`capabilities` 与 `reasoningEffort`。直连路由必须是池内条目。
- **路由。** 对每个角色，条件规则按顺序求值，然后是可选的 AI 路由模型，最后是链首。规则可测试提示词包含、正则、必需输入模态、最小上下文窗口以及用户声明的能力标签。
- **回退。** 在主会话上，可恢复的 provider 失败在 provider 自身重试耗尽后，会通过续跑轮次沿配置的回退角色链前进。被委派的子代理在 0.3.0 中不会自动重试，详见[回退行为](#回退行为)。
- **统一快速角色与功能绑定。** `bindings.fast` 或字面名为 `fast` 的角色是统一快速角色：当上下文压缩、会话标题、Timeline 报告与 Auto Review 自己的绑定为关闭时跟随它，其他插件也可通过 Host 服务 `ctx.modelRoles` 解析它。`delegateDefault` 为既未指定角色也未指定路由的委派提供默认角色。
- **当前委派协议。** 开启 `exposure.delegateTool` 后，插件在每个 agent 自己的作用域中以 `delegate.toolName`（默认 `subagent`）注册可路由的委派工具，遮蔽外层预设作用域中的同名官方工具，不需要 `modelSelectionSettings` 前置条件。工具立即返回子代理名称，父代理收到完成通知；Agent Team 成员就是普通子代理，同样可以指定角色或模型。

## 安装

要求 DSH 0.4.x（已针对 0.4.0-rc.1 开发并测试；peer 依赖接受 0.4.0-rc.1 及以上）。

```sh
dsh plugin --profile <profile> add @snnh/dsh-role-config
dsh plugin --profile <profile> add github:snnh/dsh-role-config
```

第一条命令从 npm 安装，第二条从 GitHub 安装。`lib/` 下构建好的 Host 与浏览器模块及其声明随仓库提交并随包发布（`lib/**/*.js`、`lib/types/**/*.d.ts`，以及 `cordis.patch.yml`、`locale/` 与 `icon.svg`），因此 git 安装不需要构建步骤，也不需要 `allowBuilds` 放行。改动 `src/` 后执行 `npm run build` 并提交产物。

bundle patch 会插入一行：`id: role-config`，名称为 `@snnh/dsh-role-config`。

## 显式开启配置

首次挂载不注册任何工具、不插入任何提示、也不改动任何 agent：`exposure.delegateTool`、`exposure.listTool` 与 `exposure.sessionStart` 默认 `false`；`routing.aiEnabled` 默认 `false`；所有绑定默认 `off`；`pool` 与 `roles` 初始为空。在你打开某个暴露面之前，官方委派工具照常服务。

最小开启示例：

```yaml
- id: role-config
  config:
    exposure:
      delegateTool: true
      listTool: true
    pool:
      - provider: deepseek-official
        model: deepseek-chat
        description: Fast general-purpose model for everyday coding work
        reasoningEffort: medium
      - provider: deepseek-official
        model: deepseek-reasoner
        description: Stronger model for debugging, design, and analysis
    roles:
      - id: fast
        label: Fast
        description: Quick, inexpensive tasks
        chain:
          - provider: deepseek-official
            model: deepseek-chat
      - id: premium
        label: Premium
        description: Hard reasoning and multi-step debugging
        chain:
          - provider: deepseek-official
            model: deepseek-reasoner
          - provider: deepseek-official
            model: deepseek-chat
    bindings:
      compact: { kind: role, role: fast }
      sessionTitle: { kind: role, role: fast }
      fast: { kind: role, role: fast }
    routing:
      fallback: true
      fallbackRole: fast
    delegate:
      provider: spawn
      toolName: subagent
```

`exposure.sessionStart` 可单独开启，用于在每个主会话的提示开头插入目录。此处省略了 `delegateDefault`，因此既未指定 `role`、也未指定 `provider` + `model` 的委派会从父代理继承路由。

## 配置参考

默认值来自插件 `Config` schema。所有字段都是实时的：设置页编辑该配置段时无需重新挂载插件。

### `pool`

主 agent 可以直接点名的模型。条目按 `provider` + `model` 唯一。

- `provider`（string，必填）：已注册的 LLM provider 路由。
- `model`（string，必填）：provider 拥有的模型 id。
- `label`（string，可选）：显示名；目录在未设置时回退到模型 id。
- `description`（string）：用操作者的话描述模型擅长什么；模型目录与可选的 AI 路由都会读取它。
- `capabilities`（string[]，默认 `[]`）：用户声明的能力标签（如 `vision`、`long-context`），供规则的 `capabilities` 条件测试。
- `reasoningEffort`（string，可选）：由此池条目解析出的路由所携带的显式推理强度。直连委派的 `reasoning_effort` 参数会覆盖它。

### `roles`

供委派工具按 id 使用的角色预设。

- `id`（string，必填）：稳定 id，在角色间唯一。
- `label`（string，必填）：显示给用户的名称，并与描述一起提供给模型。
- `description`（string，可选）：角色用途；模型据此选择角色。
- `chain`（路由数组，默认 `[]`）：优先级顺序；链首先服务，失败逐级向下。每个成员都必须是池内路由，且不能在同一角色中重复。成员形如 `{ provider, model, reasoningEffort? }`；池条目设置了 `reasoningEffort` 时以池条目为准。
- `rules`（数组，默认 `[]`）：在链首之前按顺序求值。每条规则有 `label?`、`when` 与 `use`（必须是该角色链上的路由成员）。`when` 中写出的每个条件都必须成立，且至少要写一个条件：
  - `promptAny`（string[]）：委派提示包含其中任一子串，不区分大小写。
  - `promptRegex`（string）：委派提示匹配该 JavaScript 正则表达式。
  - `modalities`（string[]）：路由由适配器声明的输入模态包含列出的每一项（如 `image`）。未声明的模态不匹配。
  - `minContextWindow`（number）：路由由适配器声明的上下文窗口不少于该 token 数。未声明的上下文窗口不匹配。
  - `capabilities`（string[]）：池条目声明的能力标签包含列出的每一个标签。

### `bindings`

每个绑定是 `{ kind: off }` 或 `{ kind: role, role: "<role id>" }`。

- `compact`：上下文压缩。绑定 `@deepseek-ai/dsh-compaction-basic` 行，写入 `summarizationProvider` 与 `summarizationModel`。
- `sessionTitle`：会话标题。需要 base bundle 提供的 `auxiliary-model-*` 偏好行。绑定 `auxiliary-model-session-title` 行（`@deepseek-ai/dsh-auxiliary-model/slot`），写入 `model` 与 `reasoningEffort`。
- `timeline`：Timeline 区间与汇总报告。绑定 `auxiliary-model-timeline-report` 行（`@deepseek-ai/dsh-auxiliary-model/slot`），写入 `model` 与 `reasoningEffort`。
- `autoReview`：Auto Review 审核。绑定 `auxiliary-model-auto-review` 行（`@deepseek-ai/dsh-auxiliary-model/slot`），写入 `model` 与 `reasoningEffort`。
- `delegateDefault`：委派既未指定 `role`、也未指定 `provider` + `model` 时使用的角色；`off` 表示让子代理从父代理继承。
- `fast`：统一快速角色。`bindings.fast` 为 `kind: role` 时优先；否则字面 id 为 `fast` 的角色即快速角色。`compact`、`sessionTitle`、`timeline` 与 `autoReview` 在 `kind: off` 且配置了快速角色时跟随快速角色；没有快速角色时会清空对应字段并恢复功能默认。功能显式设置的 `kind: role` 优先于快速角色。

### `exposure`

- `listTool`（boolean，默认 `false`）：在主会话 agent 上注册 `list_model_roles` 工具。
- `sessionStart`（boolean，默认 `false`）：在每个主会话开头把角色与模型目录插入系统提示。
- `delegateTool`（boolean，默认 `false`）：在每个 agent 作用域中以 `delegate.toolName` 注册可路由的委派工具。关闭后会移除这些注册。在 `delegateTool` 关闭期间（包括挂载时），Host 还会把可编辑行 config 中嵌套的官方 `@deepseek-ai/dsh-tool-subagent` 行上工具名匹配的字面量 `disabled: true` 标记移除；表达式求值的 `disabled` 与顶层 Loader 行的 `disabled` 标记保持不动。

### `routing`

- `fallback`（boolean，默认 `true`）：启用主会话在可恢复失败后的回退。
- `fallbackRole`（string，可选）：其链作为主会话回退顺序以及直连池路由规划链尾部的角色 id。必须是已存在的角色；未设置时不执行回退。
- `aiEnabled`（boolean，默认 `false`）：没有条件规则命中时询问路由器模型。
- `aiProvider`、`aiModel`（string，可选）：路由器路由；`aiEnabled` 为 true 时两者都必填。路由器路由不必在模型池中。
- `aiTimeoutMs`（number，默认 `8000`）：单次路由器裁决的截止时间（毫秒）；`aiEnabled` 为 true 时必须为正数。路由器调用失败、超时或未返回可用成员时，由链首服务。

### `delegate`

- `provider`（string，默认 `spawn`）：工具启动运行时使用的子代理 provider。provider 未注册时，工具会以可操作的错误拒绝调用。
- `toolName`（string，默认 `subagent`）：模型可见的工具名。使用官方工具名可遮蔽它，改用其他名字可避免冲突。若同一 agent 作用域中已有其他工具占用该名字，role-config 会告警并保留那个工具。没有作用域上下文的 agent 不会获得可路由的委派工具。

### 校验

跨字段校验会报告：重复或未命名的池条目、链成员不在池中或在同一角色内重复、重复的角色 id、规则目标不在该角色链中、非法正则、没有条件的规则、绑定或回退角色指向不存在的角色、开启 AI 路由却缺少 provider/model 对或超时非正数，以及 `delegate.provider` 或 `delegate.toolName` 为空。设置页会列出这些问题并阻止保存；`list_model_roles` 会把它们带给模型；Host 仍会提供部分配置好的配置段，并在无法规划委派的位置报告可操作的错误。

## 路由与委派

可路由的委派工具（默认 `subagent`）按如下方式解析每次调用：

1. 参数检查：只能传 `role` 或 `provider` + `model`，二者不能同时出现。`provider` 与 `model` 必须成对提供。`reasoning_effort` 必须配合 `provider` + `model`。
2. 命名的 `role`（或调用既未指定角色也未指定路由时的 `bindings.delegateDefault` 角色）依次由角色的规则、可选的 AI 路由器（`routing.aiEnabled` 开启时）与链首解析。规划的链为选中的成员在前，随后是该角色链的其余成员。
3. 直连的 `provider` + `model` 必须在池中。显式 `reasoning_effort` 会覆盖池条目的推理强度；否则使用池条目的推理强度。在启用回退且配置了 `fallbackRole` 时，规划的链为主路由后接回退角色的链（去重）。
4. 既没有角色（也没有默认角色）也没有路由时，子代理像官方工具一样从父代理继承路由。

规划出路由后，工具会在启动子代理前用 LLM 运行时解析该模型；没有适配器接受的路由会让调用以可操作的错误失败，且不会启动子代理。

委派使用当前激活协议：工具调用 `ctx.subagents.startActivation` 并立即返回 `{ kind: "activation", name }`，渲染为 `started subagent <name>`。子代理完成时由运行时向父代理投递完成通知。可用 `send_message` 继续或引导子代理。没有 `run_in_background` 参数，也没有同步结果；这是相对 0.1.x 的破坏性变更。

### 工具参数

- `description`（string，必填）：用于显示的简短（3-5 个词）任务标签，使用用户当前请求的语言。
- `name`（string，可选）：子代理名称，在你创建的子代理间唯一（小写字母、数字与连字符，以字母开头，最多 32 个字符；保留 `lead`）。
- `prompt`（string，必填）：交给子代理的完整、自包含任务。
- `role`（string，可选）：`list_model_roles` 列出的角色 id；由操作者的路由规则决定其后的模型。
- `provider`（string，可选）：池模型的 provider 路由，与 `model` 一起提供。
- `model`（string，可选）：`list_model_roles` 列出的池模型 id，与 `provider` 一起提供。
- `reasoning_effort`（string，可选）：直连 `provider` + `model` 路由的推理强度 id；省略时使用池模型的默认推理强度。

按路由启动的子代理使用路由的推理强度（来自池条目或显式 `reasoning_effort`）；没有时使用子代理模型的默认值。父代理的推理强度不会复制给按路由启动的子代理。

Agent Team 成员是通过同一工具启动的普通子代理，因此同样接受 `role`、`provider` + `model` 与 `reasoning_effort`；Agent Team 的选择也走同一个 `subagent` 工具。

## 回退行为

回退由 `routing.fallback` 与 `routing.fallbackRole` 控制。只有可恢复失败才符合条件：失败码为 `RATE_LIMIT`、`SERVER`、`TIMEOUT`、`TRANSPORT` 或 `STREAM_CLOSED`，或 HTTP 状态为 408、429、5xx。`AUTH`、`QUOTA`、`ACCOUNT_QUOTA`、`INVALID_REQUEST`、上下文窗口错误、图片错误以及其他 4xx 失败会固定路由并让原失败照常上报。

回退只在 provider 重试耗尽后执行。插件在 `agent/request-finish` 瀑布流中位于下游监听器（如 provider 重试策略与图片卸载）之后；如果有下游监听器接管了失败，或失败不可恢复，role-config 不做任何事。

DSH 在步骤准备时固定 `provider`、`model` 与推理强度，并禁止在 `agent/request` 中修改它们。因此在主会话（`origin !== "subagent"` 且委派深度为 0）上，回退通过启动一个续跑轮次实现：

- 当失败轮次以可恢复的 `turn/end` 错误进入空闲、会话当前模型仍是失败路由、且没有排队输入（`nextTurn` 或 `nextStep`）时，插件选择 `fallbackRole` 链中下一个尚未尝试的成员，并排入一条空内容的 retry 消息，其 source 为 `{ kind: "retry", roleConfigFallback: true, from, to }`。
- 续跑轮次会把实际使用的 provider、model 与推理强度记录到请求头与助手消息中。回退不会覆盖并发的用户模型切换或排队输入；这些情况下会跳过重试。
- 每个候选项在一个用户轮次内最多尝试一次。新的用户消息，或不属于 role-config 回退的手动重试，会重置已尝试集合。链耗尽时原失败照常上报并记录告警。
- 会话中的模型切换提示依赖 DSH 的 `installModelSelection` 安装在主会话的 setup 作用域中（Web/API 与 ACP 会话控制器会安装它）；role-config 自身不添加提示。
- 回退只改变会话选中的模型，不改变部署或用户默认模型。

### 规划链

- 角色规划的链为选中的成员在前，随后是该角色链的其余成员。
- 直连池路由规划的链为主路由后接 `fallbackRole` 链（去重），前提是 `routing.fallback` 开启且设置了 `fallbackRole`。

### 已知限制：被委派的子代理

DSH 会立即结算失败的子代理激活，公共 seam 无法在失败的步骤内切换模型。因此 0.3.0 中子代理回退/重试不会自动发生：role-config 只把子代理的规划链记录用于诊断（会记录下一个本应尝试的路由），子代理的失败照常上报。直连池回退链也按同样方式为工具支持的路由做规划与跟踪，但自动续跑目前只对主会话实现。

## 快速角色服务

Host 插件提供 `ctx.modelRoles`。其他插件可用 `ctx.inject(['modelRoles'], ...)` 注入，或用 `ctx.get('modelRoles')` 读取：

- `resolveFast(): Promise<ResolvedModelRole | undefined>` 解析统一快速角色。目标为 `bindings.fast`（当其为 `kind: role` 时），否则是字面 id 为 `fast` 的角色。没有快速角色、角色没有成员或没有可用路由时返回 `undefined`。它会准备实时能力事实，优先选择链顺序中首个当前可服务的成员，若没有任何成员报告可用则回退到链首。
- `resolveRole(roleId: string): Promise<ResolvedModelRole | undefined>` 把命名角色解析为链顺序中首个当前可服务的成员，必要时回退到链首；角色不存在或为空时返回 `undefined`。

两者都返回 `{ role, provider, model, reasoningEffort? }`；解析出的池条目或路由成员带推理强度时包含 `reasoningEffort`。服务读取实时设置与能力事实，因此会跟随设置编辑与 `llm/adapters-updated`，无需重新挂载。

```ts
const roles = ctx.get('modelRoles')
const fast = await roles?.resolveFast()
if (fast !== undefined) {
  const route = fast.reasoningEffort === undefined
    ? { provider: fast.provider, model: fast.model }
    : { provider: fast.provider, model: fast.model, reasoningEffort: fast.reasoningEffort }
  // use route for an auxiliary model call
}
```

功能绑定使用同一套解析。挂载时、`loader/volatile-update` 时以及 `llm/adapters-updated` 时，Host 通过配置编辑器把解析出的路由写入功能行：

- `bindings.compact` -> `@deepseek-ai/dsh-compaction-basic` 行：`summarizationProvider`、`summarizationModel`。
- `bindings.sessionTitle` -> `auxiliary-model-session-title` 行（`@deepseek-ai/dsh-auxiliary-model/slot`）：`model`、`reasoningEffort`。
- `bindings.timeline` -> `auxiliary-model-timeline-report` 行（`@deepseek-ai/dsh-auxiliary-model/slot`）：`model`、`reasoningEffort`。
- `bindings.autoReview` -> `auxiliary-model-auto-review` 行（`@deepseek-ai/dsh-auxiliary-model/slot`）：`model`、`reasoningEffort`。

行可以位于 profile 层，也可以嵌套在可编辑的预设行中（如出厂 Web profile）；两种都会通过 `configEditor.edit` 重写，校验与协调仍由 Loader 负责。编辑器不接受的行、被禁用的行（包括位于字面禁用组内的行），或没有已挂载插件实例的行会保持不变。没有配置编辑器时，已配置的绑定会告警，功能保持自身默认。只有当绑定需要携带的字段（provider/model 对或辅助槽 `model` 对象，以及推理强度）与行当前值不同时才会写入。

上下文压缩只接受 provider/model 对，没有独立推理强度字段，因此 role-config 不会把角色的 `reasoningEffort` 写入其中。会话标题、Timeline 报告与 Auto Review 使用辅助槽行，接受 `{ provider, model }` 形式的 `model` 以及显式 `reasoningEffort`；清空绑定时两者都会被移除，恢复任务声明的默认值。

## 设置页

在 Web 侧栏打开 **Plugins**，选择 **Role Config**。页面以 key `@snnh/dsh-role-config#role-config` 注册到 `plugins.row.config`，并在 Host 提供 `role-config` 设置命名空间期间挂载。它编辑这一行的配置。

模型选择器由 `ctx.remote.models.catalog()` 构建，并在 `settings/document-updated`、`llm/adapters-updated` 与 `connection/reset` 时刷新。若有 provider 未能返回模型列表，页面会把目录标记为部分可用并显示已响应的 provider；若目录请求本身失败，则显示错误与重新加载按钮。不再被任何适配器提供的池路由会保留在池中并显示为不可用。

页面可编辑：

- 模型池：从适配器目录挑选模型，编辑显示名、推理强度、描述与能力标签；
- 角色预设：id、名称、描述、优先级链（从池中添加、调整顺序、移除）以及路由规则（提示词关键词、正则、模态、最小上下文窗口、能力标签、目标成员）；
- 暴露面与路由：`exposure.listTool`、`exposure.sessionStart`、`exposure.delegateTool`、**恢复官方委派工具**、`routing.fallback`、`routing.fallbackRole` 以及 AI 路由器（启用、provider、模型、超时）；
- 功能绑定：`compact`、`sessionTitle`、`delegateDefault`、`fast`、`timeline` 与 `autoReview`，各自选择关闭或某个角色；
- 委派接线：`delegate.provider` 与 `delegate.toolName`。

编辑先暂存在草稿中，保存时以一次带修订号保护的变更写入六个顶层字段（`pool`、`roles`、`bindings`、`exposure`、`routing`、`delegate`）。校验问题会在保存前列出并阻止无效保存；别处修改了设置会报告冲突，而不会覆盖。设置只存在内存中的部署会显示只读提示。

**恢复官方委派工具**按钮会暂存 `exposure.delegateTool: false` 并一键保存（接管开启时按钮可用）。随后 Host 移除每个 agent 的可路由注册，并清除遗留在嵌套官方 `@deepseek-ai/dsh-tool-subagent` 行上的字面量 `disabled: true` 标记。

远程访问：Web 应用默认只监听回环。若要通过 LAN 地址访问 GUI（及本页），用 `--host <local-ip>` 绑定本机网卡，并对除该绑定地址外的 authority 添加 `--trusted-host <authority>`（部署的 `connection.trustedHosts`）。启动令牌与会话认证仍然生效。

## 模型能看到什么

| 暴露面 | 内容 | 时机 |
| --- | --- | --- |
| `list_model_roles` | 角色（`id`、`label`、`description`）、池模型（`provider`、`model`、`label`、`description`）与配置问题 | 仅主会话 agent，且仅在模型调用时；需要 `exposure.listTool` |
| 系统提示段 `role-config:catalog` | 同一份目录的紧凑渲染版 | 仅主会话 agent，在会话开始时；需要 `exposure.sessionStart` |
| 可路由委派工具（`delegate.toolName`，默认 `subagent`） | 工具描述、委派引导段 `tool:subagent`，以及参数 `description`、`name`、`prompt`、`role`、`provider`、`model`、`reasoning_effort` | 每个 agent 作用域；需要 `exposure.delegateTool` |

角色的链、路由规则与 AI 路由器的裁决**从不**到达发起委派的模型。角色只暴露 id、label 与 description；池模型暴露 provider、model、label 与 description。被委派的子代理不会获得列目录工具或会话开头目录；它们从收到的任务中了解自己的角色。

## 限制

- **子代理回退不会自动发生。** DSH 会立即结算失败的被委派子代理激活，公共 seam 无法在失败的步骤内切换 `provider`、`model` 或推理强度。0.3.0 中只在诊断层面跟踪子代理的规划链；回退与重试只对主会话生效。
- **回退只改变会话选择。** 它不会改变用户或部署默认模型；续跑轮次只为该会话选择另一个模型。
- **部分辅助功能仍不能绑定。** `compact`、`sessionTitle`、`timeline` 与 `autoReview` 通过可编辑配置行绑定。translator 的付费路由仍固定为原生 `deepseek-flash` 模型，没有通用角色绑定；后续辅助插件可直接消费 `ctx.modelRoles`（`resolveFast` / `resolveRole`）。
- **绑定功能本身没有回退。** 设置或适配器变化时，绑定写入首个当前可服务的成员。上下文压缩只接受 provider/model，而会话标题、Timeline 报告与 Auto Review 还会接收绑定成员的 `reasoningEffort`。
- **绑定需要可编辑的行。** 没有可编辑行的绑定功能会保持自身默认并记录告警；写入需要 Host 的配置编辑器。
- **UI 词典为 `en` 与 `zh`。** 其他语言回退到英文。

## 开发

```sh
DSH_CHECKOUT=/path/to/deepseek-harness npm run link:dev
npm run typecheck
npm test
npm run build
```

- `npm run link:dev` 把 `node_modules` 链接到 `DSH_CHECKOUT` 指定的 DSH 源码 checkout（默认是同级 `deepseek-harness/` 目录），使类型检查与测试针对本地 DSH 包运行；该 checkout 必须已安装依赖。
- `npm run typecheck` 运行 `tsc -p tsconfig.test.json`。
- `npm test` 运行 Vitest 测试套件。
- `npm run build` 编译 TypeScript 并打包浏览器部分（`build/client-bundle.mjs`）；`npm run build:client` 只打包浏览器部分。

`lib/` 下构建好的模块与声明随仓库提交并发布；改动 `src/` 后请重新构建并提交。许可证：MIT。
