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
import { fastBindingTarget, resolveBindingRoute } from './bindings.js';
import { fallbackOrder, indexRoles } from './routing.js';
import { routeKey } from './settings.js';
/**
 * Create the Host model-role service over live settings and capabilities.
 * @param options - live settings reader and capability directory.
 * @returns the service facade.
 */
export function createModelRoleService(options) {
    const routeOf = (settings, route) => {
        const effort = settings.pool.find(entry => routeKey(entry) === routeKey(route))?.reasoningEffort
            ?? (route.reasoningEffort !== undefined && route.reasoningEffort.length > 0 ? route.reasoningEffort : undefined);
        return {
            role: '',
            provider: route.provider,
            model: route.model,
            ...effort === undefined || effort.length === 0 ? {} : { reasoningEffort: effort },
        };
    };
    const resolveRole = async (roleId) => {
        const settings = options.settings();
        const role = indexRoles(settings).get(roleId);
        if (role === undefined || role.chain.length === 0)
            return undefined;
        await options.capabilities.prepare(settings);
        const target = { kind: 'role', role: roleId };
        const route = resolveBindingRoute(settings, options.capabilities, target);
        if (route === undefined)
            return undefined;
        return { ...routeOf(settings, route), role: roleId };
    };
    return {
        async resolveFast() {
            const settings = options.settings();
            const target = fastBindingTarget(settings);
            if (target === undefined || target.role === undefined)
                return undefined;
            const role = indexRoles(settings).get(target.role);
            if (role === undefined || role.chain.length === 0)
                return undefined;
            await options.capabilities.prepare(settings);
            const order = fallbackOrder(role, role.chain[0]);
            const route = order.find(member => options.capabilities.available(member)) ?? role.chain[0];
            if (route === undefined)
                return undefined;
            // Keep the helper exported from bindings for direct route resolution;
            // fallbackOrder already placed the available member first.
            const resolved = resolveBindingRoute(settings, options.capabilities, target) ?? route;
            return { ...routeOf(settings, resolved), role: target.role };
        },
        resolveRole,
    };
}
//# sourceMappingURL=role-service.js.map