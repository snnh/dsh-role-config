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
import type { CapabilityDirectory } from './capabilities.ts';
import type { RoleConfigSettings } from './settings.ts';
/** One role resolved to a concrete model call route. */
export interface ResolvedModelRole {
    /** Role id that supplied the route. */
    readonly role: string;
    /** Provider route. */
    readonly provider: string;
    /** Provider-owned model id. */
    readonly model: string;
    /** Explicit reasoning effort, when the member carries one. */
    readonly reasoningEffort?: string;
}
/** Host service exposed as `ctx.modelRoles`. */
export interface ModelRoleService {
    /**
     * Resolve the unified fast role: the configured `bindings.fast` role, or a
     * role literally named `fast`, preferring a currently servable member.
     * @returns the resolved route, or undefined when no fast role is usable.
     */
    resolveFast(): Promise<ResolvedModelRole | undefined>;
    /**
     * Resolve one role id to its first currently servable member.
     * @param roleId - role id to resolve.
     * @returns the resolved route, or undefined when the role is missing or empty.
     */
    resolveRole(roleId: string): Promise<ResolvedModelRole | undefined>;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        /** Unified model role service provided while role-config is mounted. */
        modelRoles: ModelRoleService;
    }
}
/**
 * Create the Host model-role service over live settings and capabilities.
 * @param options - live settings reader and capability directory.
 * @returns the service facade.
 */
export declare function createModelRoleService(options: {
    settings(): RoleConfigSettings;
    capabilities: CapabilityDirectory;
}): ModelRoleService;
//# sourceMappingURL=role-service.d.ts.map