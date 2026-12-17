/**
 * Unified model-role resolution for other plugins.
 *
 * Role config owns the operator's model pool, roles, and the semantic `fast`
 * role. Consumers that make auxiliary model calls (content lens, translation,
 * review, reports, or future harness features) can read the resolved route
 * from the Host `modelRoles` service instead of duplicating role parsing.
 *
 * @module @snnh/dsh-role-config/role-service
 */

import type { CapabilityDirectory } from './capabilities.ts'
import type {} from '@deepseek-ai/cordis'
import { fastBindingTarget, resolveBindingRoute } from './bindings.ts'
import { fallbackOrder, indexRoles } from './routing.ts'
import type { RoleConfigSettings, RouteMember } from './settings.ts'
import { routeKey } from './settings.ts'

/** One role resolved to a concrete model call route. */
export interface ResolvedModelRole {
  /** Role id that supplied the route. */
  readonly role: string
  /** Provider route. */
  readonly provider: string
  /** Provider-owned model id. */
  readonly model: string
  /** Explicit reasoning effort, when the member carries one. */
  readonly reasoningEffort?: string
}

/** Host service exposed as `ctx.modelRoles`. */
export interface ModelRoleService {
  /**
   * Resolve the unified fast role: the configured `bindings.fast` role, or a
   * role literally named `fast`, preferring a currently servable member.
   * @returns the resolved route, or undefined when no fast role is usable.
   */
  resolveFast(): Promise<ResolvedModelRole | undefined>
  /**
   * Resolve one role id to its first currently servable member.
   * @param roleId - role id to resolve.
   * @returns the resolved route, or undefined when the role is missing or empty.
   */
  resolveRole(roleId: string): Promise<ResolvedModelRole | undefined>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Unified model role service provided while role-config is mounted. */
    modelRoles: ModelRoleService
  }
}

/**
 * Create the Host model-role service over live settings and capabilities.
 * @param options - live settings reader and capability directory.
 * @returns the service facade.
 */
export function createModelRoleService(options: {
  settings(): RoleConfigSettings
  capabilities: CapabilityDirectory
}): ModelRoleService {
  const routeOf = (settings: RoleConfigSettings, route: RouteMember): ResolvedModelRole => {
    const effort = settings.pool.find(entry => routeKey(entry) === routeKey(route))?.reasoningEffort
      ?? (route.reasoningEffort !== undefined && route.reasoningEffort.length > 0 ? route.reasoningEffort : undefined)
    return {
      role: '',
      provider: route.provider,
      model: route.model,
      ...effort === undefined || effort.length === 0 ? {} : { reasoningEffort: effort },
    }
  }
  const resolveRole = async (roleId: string): Promise<ResolvedModelRole | undefined> => {
    const settings = options.settings()
    const role = indexRoles(settings).get(roleId)
    if (role === undefined || role.chain.length === 0) return undefined
    await options.capabilities.prepare(settings)
    const target = { kind: 'role' as const, role: roleId }
    const route = resolveBindingRoute(settings, options.capabilities, target)
    if (route === undefined) return undefined
    return { ...routeOf(settings, route), role: roleId }
  }
  return {
    async resolveFast() {
      const settings = options.settings()
      const target = fastBindingTarget(settings)
      if (target === undefined || target.role === undefined) return undefined
      const role = indexRoles(settings).get(target.role)
      if (role === undefined || role.chain.length === 0) return undefined
      await options.capabilities.prepare(settings)
      const order = fallbackOrder(role, role.chain[0])
      const route = order.find(member => options.capabilities.available(member)) ?? role.chain[0]
      if (route === undefined) return undefined
      // Keep the helper exported from bindings for direct route resolution;
      // fallbackOrder already placed the available member first.
      const resolved = resolveBindingRoute(settings, options.capabilities, target) ?? route
      return { ...routeOf(settings, resolved), role: target.role }
    },
    resolveRole,
  }
}
