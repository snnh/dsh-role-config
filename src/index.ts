/**
 * dsh-role-config: role presets, a model pool, and a unified fast role for
 * delegation and auxiliary model calls on DSH 0.3.
 *
 * Two model-visible surfaces, both off until configured:
 *
 * - `list_model_roles` answers what roles exist and which pool models the
 *   model may name. It is registered on top-level agents only: a delegated
 *   child learns its role from the task it was handed.
 * - The delegation tool (`subagent` by default) accepts `role` or an explicit
 *   pool route and lets the operator's rules pick the model. It follows the
 *   current activation protocol, so delegated children and Agent Team members
 *   both receive a model-facing name immediately and report through the normal
 *   parent notification.
 *
 * A role's members never reach the model: the listing carries names and
 * descriptions only, and routing stays Host-side. Top-level sessions fall back
 * along the configured fallback role after recoverable request failures; the
 * Host also exposes the resolved fast role through `ctx.modelRoles`.
 *
 * @module @snnh/dsh-role-config
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only: the Loader owns the `loader/volatile-update` event used below.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { LlmRuntime } from '@deepseek-ai/dsh-llm'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { applyBindings, BINDABLE_FEATURES, effectiveBindingTarget } from './bindings.ts'
import { CapabilityDirectory } from './capabilities.ts'
import { projectCatalog, renderCatalog } from './catalog.ts'
import { FailoverRegistry, installFailover } from './failover.ts'
import { DelegationPlanner } from './plan.ts'
import { restoreOfficialTool } from './restore.ts'
import { createModelRoleService } from './role-service.ts'
import { indexRoles } from './routing.ts'
import { registerDelegateTool } from './tools/delegate.ts'
import type { RoleCatalogSource } from './tools/list-model-roles.ts'
import { registerListRolesTool } from './tools/list-model-roles.ts'
import { Config as RoleConfigSchema, inspectRoleConfig } from './settings.ts'
import type {
  PluginConfig,
  RoleConfigSettings,
} from './settings.ts'

export const name = 'role-config'

export type { ModelRoleService, ResolvedModelRole } from './role-service.ts'

/** Services the apply body reads immediately. */
export const inject = ['tools', 'agents']

/** Plugin configuration: every field is a live reference the Plugins page can edit. */
export type Config = PluginConfig

/** The plugin's Config schema, exported for the Loader. */
export const Config = RoleConfigSchema

/** Read one detached settings snapshot from the live references. */
export function settingsSnapshot(config: Config): RoleConfigSettings {
  return {
    pool: config.pool.get(),
    roles: config.roles.get(),
    bindings: config.bindings.get(),
    exposure: config.exposure.get(),
    routing: config.routing.get(),
    delegate: config.delegate.get(),
  }
}

/** Whether an agent is a top-level session's agent rather than a delegate. */
export function isTopLevel(agent: Agent): boolean {
  const { header } = agent.session
  return header.origin !== 'subagent' && (header.delegationDepth ?? 0) === 0
}

/**
 * Mount the role-config plugin.
 * @param ctx - the plugin's Host context.
 * @param config - live configuration references.
 */
export function apply(ctx: Context, config: Config): void {
  /** One diagnostic, where both the operator's console and the log can see it. */
  const warn = (message: string, ...args: unknown[]): void => {
    ctx.logger.warn(`role-config: ${message}`, ...args)
    // The shipped compositions mount no logger exporter, so an operator-facing
    // diagnostic must also reach the process console.
    console.warn(`[role-config] ${message}`, ...args)
  }

  /** One operator-facing success line; the takeover switch reports its repair here. */
  const info = (message: string, ...args: unknown[]): void => {
    ctx.logger.info(`role-config: ${message}`, ...args)
    // The shipped compositions mount no logger exporter, so a line the
    // operator must be able to see also reaches the process console.
    console.info(`[role-config] ${message}`, ...args)
  }

  const source: RoleCatalogSource = {
    settings: () => settingsSnapshot(config),
    problems: () => inspectRoleConfig(settingsSnapshot(config)),
  }
  const llm: LlmRuntime | undefined = ctx.get('llm')
  const capabilities = new CapabilityDirectory(llm)
  // Adapter routes come and go while the Host runs; cached facts must not
  // survive that.
  ctx.on('llm/adapters-updated', () => {
    capabilities.invalidate()
  })

  // A Host service so other plugins can resolve the unified fast role without
  // parsing the settings document themselves.
  const modelRoles = createModelRoleService({
    settings: () => settingsSnapshot(config),
    capabilities,
  })
  ctx.provide('modelRoles', modelRoles)

  // Function bindings are re-derived whenever the settings or the adapter
  // catalog move; one serial queue keeps the writes ordered.
  let bindingSync: Promise<void> = Promise.resolve()
  const syncBindings = (): void => {
    bindingSync = bindingSync.then(async () => {
      const settings = settingsSnapshot(config)
      if (BINDABLE_FEATURES.some(feature => effectiveBindingTarget(settings, feature.key).kind === 'role')) {
        await capabilities.prepare(settings)
      }
      await applyBindings({ ctx, settings, capabilities, warn })
    }).catch((error: unknown) => {
      warn('function binding sync failed: %s', error)
    })
  }

  // Switching the takeover off must restore the official tool, not remove
  // delegation: a composition that disabled the official row for this plugin
  // is repaired before the next agent composes. The scan is idempotent and
  // writes nothing once no marker is left.
  let restoreSync: Promise<void> = Promise.resolve()
  const syncOfficialTool = (): void => {
    restoreSync = restoreSync.then(async () => {
      const settings = settingsSnapshot(config)
      if (settings.exposure.delegateTool) return
      const freed = await restoreOfficialTool({ ctx, toolName: settings.delegate.toolName, warn })
      if (freed.length > 0) {
        info('restored the official delegation tool on row(s) %s', freed.map(id => `"${id}"`).join(', '))
      }
    }).catch((error: unknown) => {
      warn('could not restore the official delegation tool: %s', error)
    })
  }

  const planner = new DelegationPlanner(() => settingsSnapshot(config), capabilities, llm, { warn })
  const failover = new FailoverRegistry({ warn }, {
    enabled: () => settingsSnapshot(config).routing.fallback,
    isTopLevel,
    fallbackRole: () => {
      const settings = settingsSnapshot(config)
      const roleId = settings.routing.fallbackRole ?? ''
      if (roleId.length === 0) return undefined
      const role = indexRoles(settings).get(roleId)
      return role === undefined ? undefined : { role: role.id, chain: role.chain }
    },
  })
  installFailover(ctx, failover)

  const installed = new Map<Agent, {
    catalog?: { dispose: () => Promise<void> }
    prompt?: { dispose: () => Promise<void> }
    delegate?: { dispose: () => Promise<void> }
  }>()

  const reconcile = (agent: Agent): void => {
    const previous = installed.get(agent)
    if (previous !== undefined) {
      installed.delete(agent)
      for (const fiber of [previous.catalog, previous.prompt, previous.delegate]) {
        if (fiber === undefined) continue
        void fiber.dispose().catch((error: unknown) => {
          warn('tool cleanup failed: %s', error)
        })
      }
    }
    const settings = settingsSnapshot(config)
    const entry: {
      catalog?: { dispose: () => Promise<void> }
      prompt?: { dispose: () => Promise<void> }
      delegate?: { dispose: () => Promise<void> }
    } = {}
    if (isTopLevel(agent) && settings.exposure.listTool) {
      entry.catalog = agent.ctx.inject(['tools'], (scope) => {
        registerListRolesTool(scope, source)
      })
    }
    if (isTopLevel(agent) && settings.exposure.sessionStart) {
      entry.prompt = agent.ctx.inject(['systemPrompt'], (scope) => {
        scope.systemPrompt.section({
          name: 'role-config:catalog',
          order: scope.systemPrompt.getSectionOrder('TOOL_SUBAGENT') + 50,
          text: () => renderCatalog(projectCatalog(source.settings(), source.problems())),
          retirement: 'The role config catalog is no longer available.',
        })
      })
    }
    // A per-agent tool needs a per-agent scope. An application that creates an
    // agent without one (some fixtures and embedding apps do) has nowhere for
    // the routed name to register; note it on the plugin's own log and leave
    // the agent alone rather than reporting a failure the operator cannot fix.
    if (settings.exposure.delegateTool && scopeOf(agent.ctx) === undefined) {
      ctx.logger.info(
        'role-config: agent %s has no scoped context; the delegation tool stays unregistered for it',
        agent.id,
      )
    }
    if (settings.exposure.delegateTool && scopeOf(agent.ctx) !== undefined) {
      entry.delegate = agent.ctx.inject(['tools', 'subagents'], (scope) => {
        // Registration waits for the agent's composition to settle so the
        // official tool can install itself first; this agent-scope tool is
        // nearer than the preset-scope official tool and owns the name.
        let registration: (() => void) | undefined
        const settle = setTimeout(() => {
          try {
            registration = registerDelegateTool(scope, {
              settings: () => settingsSnapshot(config),
              planner,
              failover,
              warn: (message: string) => { warn(message) },
            })
          } catch (error: unknown) {
            // A duplicate name means another plugin already owns the name in
            // this same scope; say which knob fixes it and leave that tool in place.
            warn(
              'could not register the delegation tool for agent %s: %s. Point delegate.toolName at another name '
              + 'or disable the other tool registered in this agent scope.',
              agent.id,
              error instanceof Error ? error.message : String(error),
            )
          }
        }, 0)
        return () => {
          clearTimeout(settle)
          registration?.()
        }
      })
    }
    if (entry.catalog !== undefined || entry.prompt !== undefined || entry.delegate !== undefined) installed.set(agent, entry)
  }

  for (const agent of ctx.agents.list()) reconcile(agent)
  ctx.on('agent/created', ({ agent }) => {
    reconcile(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    installed.delete(agent)
    failover.forget(agent)
  })
  // A settings write must not need a remount: both tools follow their flags,
  // and the function bindings follow the roles they were pointed at.
  ctx.on('loader/volatile-update', () => {
    for (const agent of ctx.agents.list()) reconcile(agent)
    syncBindings()
    syncOfficialTool()
  })

  syncBindings()
  syncOfficialTool()
  ctx.on('llm/adapters-updated', () => { syncBindings() })
  ctx.logger.info('role-config: mounted')
}
