---
description: "Role presets, a model pool, and a unified fast role for dsh 0.4: role-routed delegation, capability rules, top-level fallback, and function bindings."
---

# @snnh/dsh-role-config

English | [中文](README.zh.md)

## Overview

A dsh bundle for DeepSeek Harness 0.4 (developed and tested against 0.4.0-rc.1) that adds role presets, a model pool, routing rules, top-level fallback, function bindings, and a unified fast role:

- **Role presets.** The model delegates with a configured role id and the operator's rules choose the model. Each role carries an `id`, a `label`, an optional `description` the model reads, a priority `chain`, and ordered `rules`. The model never learns which member served it.
- **Model pool.** Models the model may name directly with `provider` + `model`, each with the operator's `description` and optional `label`, `capabilities`, and `reasoningEffort`. A direct route must be a pool entry.
- **Routing.** For each role, condition rules run in order, then an optional router model, then the chain head. Rules test prompt substrings, a regular expression, required input modalities, a minimum context window, and user-declared capability tags.
- **Fallback.** On a top-level session, recoverable provider failures that outlast provider retries advance along the configured fallback role chain through a continuation turn. Delegated children are not retried automatically in 0.3.0; see [Fallback behavior](#fallback-behavior).
- **Unified fast role and function bindings.** `bindings.fast`, or a role literally named `fast`, is a unified fast role that context compaction, session titles, Timeline reports, and Auto Review follow when their own binding is off, and that other plugins can resolve through the Host service `ctx.modelRoles`. `delegateDefault` gives a role to delegations that name neither a role nor a route.
- **Current delegation protocol.** With `exposure.delegateTool` on, the plugin registers its routed delegation tool in every agent's own scope under `delegate.toolName` (default `subagent`), shadowing an official tool of that name in an outer preset scope, with no `modelSelectionSettings` prerequisite. The tool returns the child's name immediately, the parent receives the completion notice, and Agent Team members are normal subagents that accept a role or model the same way.

## Install

Requires DSH 0.4.x (developed and tested against 0.4.0-rc.1; peer dependencies accept 0.4.0-rc.1 or newer).

```sh
dsh plugin --profile <profile> add @snnh/dsh-role-config
dsh plugin --profile <profile> add github:snnh/dsh-role-config
```

The first command installs from npm and the second from GitHub. The built Host and browser modules and their declarations under `lib/` are committed and shipped (`lib/**/*.js`, `lib/types/**/*.d.ts`, plus `cordis.patch.yml`, `locale/`, and `icon.svg`), so a git install needs no build step and no `allowBuilds` permission. Rebuild with `npm run build` and commit the result after changing `src/`.

The bundle patch inserts one row, `id: role-config`, named `@snnh/dsh-role-config`.

## Opt-in configuration

A fresh mount registers no tool, inserts no prompt, and changes no agent: `exposure.delegateTool`, `exposure.listTool`, and `exposure.sessionStart` default to `false`; `routing.aiEnabled` defaults to `false`; every binding defaults to `off`; and `pool` and `roles` start empty. The official delegation tool keeps serving until you enable a surface.

A minimal opt-in:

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

`exposure.sessionStart` can be enabled separately to insert the catalog at the start of each top-level session. `delegateDefault` is omitted here, so a delegation that names neither `role` nor `provider` + `model` inherits from the parent.

## Config reference

Defaults come from the plugin `Config` schema. Every field is live: the settings page edits the section without remounting the plugin.

### `pool`

Models the main agent may name directly. Entries are unique by `provider` + `model`.

- `provider` (string, required): registered LLM provider route.
- `model` (string, required): provider-owned model id.
- `label` (string, optional): display name; the catalog falls back to the model id.
- `description` (string): what the model is good at, in the operator's words; the model catalog and the optional AI router read it.
- `capabilities` (string[], default `[]`): user-declared capability tags such as `vision` or `long-context`, tested by rule `capabilities` conditions.
- `reasoningEffort` (string, optional): explicit reasoning effort carried on routes resolved from this pool entry. A direct delegation's `reasoning_effort` argument overrides it.

### `roles`

Role presets the delegation tool accepts by id.

- `id` (string, required): stable id, unique across roles.
- `label` (string, required): display name shown to the user and, with the description, to the model.
- `description` (string, optional): what the role is for; the model reads it to choose a role.
- `chain` (route array, default `[]`): priority order; the head serves first and failure walks down. Every member must be a pool route and may not repeat in one role. A member is `{ provider, model, reasoningEffort? }`; a pool entry's `reasoningEffort` is applied when set.
- `rules` (array, default `[]`): evaluated in order before the chain. Each rule has `label?`, `when`, and `use` (a route member that must be in the role's chain). In `when`, every listed condition must hold and at least one must be present:
  - `promptAny` (string[]): the delegation prompt contains any listed substring, case-insensitive.
  - `promptRegex` (string): the delegation prompt matches this JavaScript regular expression.
  - `modalities` (string[]): the route's adapter-declared input modalities contain every listed value (such as `image`). Undisclosed modalities do not match.
  - `minContextWindow` (number): the route's adapter-declared context window is at least this many tokens. An undisclosed context window does not match.
  - `capabilities` (string[]): the pool entry's declared capability tags contain every listed tag.

### `bindings`

Each binding is `{ kind: off }` or `{ kind: role, role: "<role id>" }`.

- `compact`: context compaction. Binds `@deepseek-ai/dsh-compaction-basic` rows by writing `summarizationProvider` and `summarizationModel`.
- `sessionTitle`: session titles. Requires the base bundle's `auxiliary-model-*` preference rows. Binds the `auxiliary-model-session-title` row (`@deepseek-ai/dsh-auxiliary-model/slot`) by writing `model` and `reasoningEffort`.
- `timeline`: Timeline interval and rollup reports. Binds the `auxiliary-model-timeline-report` row (`@deepseek-ai/dsh-auxiliary-model/slot`) by writing `model` and `reasoningEffort`.
- `autoReview`: Auto Review. Binds the `auxiliary-model-auto-review` row (`@deepseek-ai/dsh-auxiliary-model/slot`) by writing `model` and `reasoningEffort`.
- `delegateDefault`: role used when a delegation names neither `role` nor `provider` + `model`; `off` lets the child inherit from the parent.
- `fast`: unified fast role. `bindings.fast` with `kind: role` wins; otherwise a role whose id is literally `fast` is the fast role. `compact`, `sessionTitle`, `timeline`, and `autoReview` with `kind: off` follow the fast role when one is configured; with no fast role they clear the configured fields and use the feature default. An explicit `kind: role` on a feature wins over the fast role.

### `exposure`

- `listTool` (boolean, default `false`): register the `list_model_roles` tool on top-level agents.
- `sessionStart` (boolean, default `false`): insert the role and model catalog into the system prompt at the start of each top-level session.
- `delegateTool` (boolean, default `false`): register the routed delegation tool in every agent scope under `delegate.toolName`. Turning it off removes those registrations. While `delegateTool` is off (including on mount), the Host also removes a literal `disabled: true` marker from an official `@deepseek-ai/dsh-tool-subagent` row nested in an editable row config when its tool name matches; expression-valued `disabled` values and top-level Loader `disabled` flags are left alone.

### `routing`

- `fallback` (boolean, default `true`): enable fallback for top-level sessions after recoverable failures.
- `fallbackRole` (string, optional): role id whose chain is the fallback order for top-level sessions and the tail of a direct pool route's planned chain. Must name an existing role; when unset, fallback does not run.
- `aiEnabled` (boolean, default `false`): ask a router model when no condition rule matched.
- `aiProvider`, `aiModel` (string, optional): router route; both are required when `aiEnabled` is true. The router route does not need to be in the pool.
- `aiTimeoutMs` (number, default `8000`): deadline for one router decision in milliseconds; must be positive when `aiEnabled` is true. If the router call fails, times out, or returns no usable member, the chain head serves.

### `delegate`

- `provider` (string, default `spawn`): registered subagent provider the tool starts runs on. An unregistered provider makes the tool refuse the call with an actionable error.
- `toolName` (string, default `subagent`): model-facing tool name. Use the official tool's name to shadow it, or another name to avoid a collision. If another tool owns the same name in the same agent scope, role-config warns and leaves that tool in place. An agent created without a scoped context does not receive the routed delegation tool.

### Validation

Cross-field validation reports duplicate or unnamed pool entries, chain members outside the pool or repeated in a role, duplicate role ids, rule targets that are not in the role's chain, invalid regular expressions, rules with no condition, bindings or a fallback role naming unknown roles, AI routing without a provider/model pair or a positive timeout, and an empty delegate provider or tool name. The settings page lists these problems and blocks a save; `list_model_roles` carries them to the model; the Host still serves a partially configured section and reports actionable errors where a delegation cannot be planned.

## Routing and delegation

The routed delegation tool (`subagent` by default) resolves each call as follows:

1. Argument checks: pass either `role` or `provider` + `model`, not both. `provider` and `model` must be supplied together. `reasoning_effort` requires `provider` and `model`.
2. A named `role` (or the `bindings.delegateDefault` role when the call names neither a role nor a route) is resolved by the role's rules in order, then the optional AI router when `routing.aiEnabled` is on, then the chain head. The plan's chain is the selected member first, followed by the rest of the role's chain.
3. A direct `provider` + `model` must be in the pool. An explicit `reasoning_effort` overrides the pool entry's effort; otherwise the pool entry's effort is used. The plan's chain is the primary route followed by the configured fallback role's chain (deduplicated), when fallback is enabled.
4. With neither a role (or default role) nor a route, the child inherits the parent's route, as the official tool does.

When a route is planned, the tool resolves that model with the LLM runtime before starting the child; a route no adapter accepts fails the call with an actionable error and starts no child.

Delegation uses the current activation protocol: the tool calls `ctx.subagents.startActivation` and immediately returns `{ kind: "activation", name }`, rendered as `started subagent <name>`. The runtime delivers the completion notice to the parent when the child finishes. Continue or steer the child with `send_message`. There is no `run_in_background` parameter and no synchronous result; this is a breaking change from 0.1.x.

### Tool parameters

- `description` (string, required): short (3-5 word) task label for display, in the language of the user's current request.
- `name` (string, optional): child name, unique among the subagents you create (lower-case letters, digits, and hyphens, starting with a letter, at most 32 characters; `lead` is reserved).
- `prompt` (string, required): the complete, self-contained task for the child.
- `role` (string, optional): role id from `list_model_roles`; the operator's routing rules choose the model behind it.
- `provider` (string, optional): provider route of a pool model, supplied together with `model`.
- `model` (string, optional): pool model id advertised by `list_model_roles`, supplied together with `provider`.
- `reasoning_effort` (string, optional): reasoning effort id for a direct `provider` + `model` route; omit to use the pool model's default effort.

A routed child uses the route's reasoning effort (from the pool entry or an explicit `reasoning_effort`); without one, the child model's default applies. The parent's reasoning effort is not copied to a routed child.

Agent Team members are normal subagents started through this same tool, so they accept `role`, `provider` + `model`, and `reasoning_effort` the same way; Agent Team selection works through the same `subagent` tool.

## Fallback behavior

Fallback is controlled by `routing.fallback` and `routing.fallbackRole`. Only recoverable failures qualify: the failure code is `RATE_LIMIT`, `SERVER`, `TIMEOUT`, `TRANSPORT`, or `STREAM_CLOSED`, or its HTTP status is 408, 429, or 5xx. `AUTH`, `QUOTA`, `ACCOUNT_QUOTA`, `INVALID_REQUEST`, context-window errors, image errors, and other 4xx failures pin the route and let the failure stand.

Fallback runs only after provider retries are exhausted. The plugin listens to the `agent/request-error` waterfall after downstream listeners such as the provider retry policy and image offload; if a downstream listener claims the failure, or the failure is not recoverable, role-config does nothing.

DSH fixes `provider`, `model`, and reasoning effort when a step is prepared and forbids changing them in `agent/request`. For a top-level session (`origin !== "subagent"` and delegation depth 0), fallback therefore works by starting a continuation turn:

- When the failed turn reaches idle with a recoverable `turn/end` error, the session's current model is still the failed route, and no input is queued (`nextTurn` or `nextStep`), the plugin selects the next untried member of the `fallbackRole` chain and queues an empty retry message whose source is `{ kind: "retry", roleConfigFallback: true, from, to }`.
- The continuation turn records the actual provider, model, and effort in request headers and assistant messages. Fallback does not override a concurrent user model switch or queued input; the retry is skipped in those cases.
- Each candidate is tried at most once per user round. A new user message, or a manual retry that is not a role-config fallback, resets the attempted set. When the chain is exhausted, the original failure stands and a warning is logged.
- A model-switch notice in the session relies on DSH's `installModelSelection` being installed in the top-level session's setup scope (the Web/API and ACP session controllers install it); role-config adds no notice of its own.
- Fallback changes only the session's selected model; it does not change the deployment or user default model.

### Planned chains

- A role plan's chain is the chosen member followed by the rest of that role's chain.
- A direct pool route's plan is the primary route followed by the `fallbackRole` chain, deduplicated, when `routing.fallback` is on and `fallbackRole` is set.

### Known limitation: delegated children

DSH settles a failed child activation immediately, and no public seam can switch models inside the failed step. Child fallback/retry is therefore not automatic in 0.3.0: role-config records a child's planned chain for diagnostics only (it logs the route that would come next), and the child's failure stands. Direct pool fallback chains are planned and tracked the same way for the routes the tool supports, but automatic continuation is implemented only for top-level sessions.

## Fast role service

The Host plugin provides `ctx.modelRoles`. Other plugins can inject it with `ctx.inject(['modelRoles'], ...)` or read it with `ctx.get('modelRoles')`:

- `resolveFast(): Promise<ResolvedModelRole | undefined>` resolves the unified fast role. The target is `bindings.fast` when it is `kind: role`, otherwise a role whose id is literally `fast`. It returns `undefined` when no fast role exists, has no members, or has no usable route. It prepares live capability facts, prefers the first currently servable member in chain order, and falls back to the chain head if none is reported available.
- `resolveRole(roleId: string): Promise<ResolvedModelRole | undefined>` resolves a named role to its first currently servable member in chain order, falling back to the chain head if needed; it returns `undefined` when the role is missing or empty.

Both return `{ role, provider, model, reasoningEffort? }`; `reasoningEffort` is present when the resolved pool entry or route member carries one. The service reads live settings and capability facts, so it follows settings edits and `llm/adapters-updated` without a remount.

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

Function bindings use the same resolution. On mount, on `loader/volatile-update`, and on `llm/adapters-updated`, the Host writes the resolved route into the feature rows through the configuration editor:

- `bindings.compact` -> `@deepseek-ai/dsh-compaction-basic` rows: `summarizationProvider`, `summarizationModel`.
- `bindings.sessionTitle` -> `auxiliary-model-session-title` row (`@deepseek-ai/dsh-auxiliary-model/slot`): `model`, `reasoningEffort`.
- `bindings.timeline` -> `auxiliary-model-timeline-report` row (`@deepseek-ai/dsh-auxiliary-model/slot`): `model`, `reasoningEffort`.
- `bindings.autoReview` -> `auxiliary-model-auto-review` row (`@deepseek-ai/dsh-auxiliary-model/slot`): `model`, `reasoningEffort`.

Rows may be profile-level or nested inside an editable preset row (as in the shipped Web profile); both are rewritten through `configEditor.edit`, so validation and reconciliation stay with the Loader. Rows the editor will not accept, disabled rows (including rows inside a literally disabled group), or rows without a mounted plugin instance are left alone. Without a configuration editor, configured bindings warn and the features keep their defaults. A row is written only when the fields the binding carries (the provider/model pair or auxiliary `model` object, and the reasoning effort) differ from what it holds.

Compaction accepts only a provider/model pair and has no independent effort field, so role-config does not write a role's `reasoningEffort` into it. Session titles, Timeline reports, and Auto Review use auxiliary-slot rows that accept `model` as `{ provider, model }` plus an explicit `reasoningEffort`; clearing the binding removes both, restoring the task's declared default.

## Settings page

Open **Plugins** in the Web sidebar and select **Role Config**. The page is registered under `plugins.row.config` with key `@snnh/dsh-role-config#role-config` and mounts while the Host serves the `role-config` settings namespace. It edits that one row's configuration.

The model picker is built from `ctx.remote.models.catalog()` and refreshes on `settings/document-updated`, `llm/adapters-updated`, and `connection/reset`. If any provider fails to return a model list, the page marks the catalog partial and shows the providers that answered; if the catalog request itself fails, it shows the error with a reload button. Pool routes no longer advertised by any adapter stay in the pool and are shown as unavailable.

The page edits:

- the model pool: pick models from the adapter catalog, edit display name, reasoning effort, description, and capability tags;
- role presets: id, name, description, priority chain (add from pool, reorder, remove), and routing rules (prompt keywords, regex, modalities, minimum context window, capability tags, target member);
- surfaces and routing: `exposure.listTool`, `exposure.sessionStart`, `exposure.delegateTool`, **Restore the official delegation tool**, `routing.fallback`, `routing.fallbackRole`, and the AI router (enable, provider, model, timeout);
- function bindings: `compact`, `sessionTitle`, `delegateDefault`, `fast`, `timeline`, and `autoReview`, each off or a role;
- delegation wiring: `delegate.provider` and `delegate.toolName`.

Edits are staged in a draft and saved as one revision-fenced mutation of the six top-level fields (`pool`, `roles`, `bindings`, `exposure`, `routing`, `delegate`). Validation problems are listed before saving and block an invalid save; a settings change from elsewhere is reported as a conflict instead of being overwritten. A deployment whose settings are stored in memory only shows a read-only note.

**Restore the official delegation tool** stages `exposure.delegateTool: false` and saves in one click (the button is enabled while the takeover is on). The Host then removes the per-agent routed registration and clears a literal `disabled: true` marker left on a nested official `@deepseek-ai/dsh-tool-subagent` row.

Remote access: the Web app listens on loopback by default. To reach the GUI (and this page) at a LAN address, bind a local interface with `--host <local-ip>` and, for any authority other than that bind address, add `--trusted-host <authority>` (the deployment's `connection.trustedHosts`). The launch token and session authentication still apply.

## What the model sees

| Surface | Content | When |
| --- | --- | --- |
| `list_model_roles` | Roles (`id`, `label`, `description`), pool models (`provider`, `model`, `label`, `description`), and configuration problems | Top-level agents only, and only when called; requires `exposure.listTool` |
| System prompt section `role-config:catalog` | The same catalog rendered compactly | Top-level agents only, at session start; requires `exposure.sessionStart` |
| Routed delegation tool (`delegate.toolName`, default `subagent`) | Description, delegation guidance section `tool:subagent`, and parameters `description`, `name`, `prompt`, `role`, `provider`, `model`, `reasoning_effort` | Every agent scope; requires `exposure.delegateTool` |

A role's chain, its routing rules, and the AI router's answer never reach the delegating model. A role exposes only its id, label, and description; pool models expose provider, model, label, and description. Delegated children do not get the listing tool or the session-start catalog; they learn their role from the task they are handed.

## Limits

- **Child fallback is not automatic.** DSH settles a failed delegated child activation immediately, and no public seam can switch `provider`, `model`, or effort inside a failed step. In 0.3.0, child plan chains are tracked for diagnostics only; fallback and retry work on top-level sessions only.
- **Fallback changes only the session selection.** It never changes the user or deployment default model; the continuation turn selects another model for that session.
- **Some auxiliary features remain unbound.** `compact`, `sessionTitle`, `timeline`, and `autoReview` are bound through editable config rows. The translator's paid route remains fixed to the native `deepseek-flash` model and has no generic role binding; future auxiliary plugins can consume `ctx.modelRoles` (`resolveFast` / `resolveRole`) directly.
- **Bound features have no failover of their own.** A binding writes the first currently servable member when settings or adapters change. Compaction accepts only provider/model, while session titles, Timeline reports, and Auto Review also receive the bound member's `reasoningEffort`.
- **Bindings need editable rows.** A bound feature with no editable row stays on its own default and logs a warning; writes require the Host configuration editor.
- **UI dictionaries are `en` and `zh`.** Other locales fall back to English.

## Development

```sh
DSH_CHECKOUT=/path/to/deepseek-harness npm run link:dev
npm run typecheck
npm test
npm run build
```

- `npm run link:dev` symlinks `node_modules` to the DSH source checkout given by `DSH_CHECKOUT` (defaults to a sibling `deepseek-harness/` directory), so type checking and tests run against local DSH packages; the checkout must have its dependencies installed.
- `npm run typecheck` runs `tsc -p tsconfig.test.json`.
- `npm test` runs the Vitest suite.
- `npm run build` compiles TypeScript and bundles the browser half (`build/client-bundle.mjs`); `npm run build:client` bundles only the browser half.

The built modules and declarations under `lib/` are committed and shipped; rebuild and commit them after changing `src/`. License: MIT.
