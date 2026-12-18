/**
 * One delegation request, resolved into the model that serves it and the
 * order the others follow when it fails.
 *
 * Three ways in, in the operator's own priority:
 *
 * 1. `role` — the operator's rules decide (condition rules, then the optional
 *    router model, then the role's priority chain). The model never learns
 *    which route won.
 * 2. `provider` + `model` — the model named a pool member itself.
 * 3. neither — the configured default role, or plain inheritance from the
 *    parent agent, which is what the official tool does.
 *
 * @module @snnh/dsh-role-config/plan
 */
import { poolEntryOf } from './capabilities.js';
import { fallbackOrder, indexPool, indexRoles, selectByRules } from './routing.js';
import { askRouter } from './router.js';
import { routeKey, routeLabel } from './settings.js';
/**
 * Resolve delegation requests against the live settings.
 *
 * Rules and capabilities are read per request: a settings write or a newly
 * configured adapter must be visible on the very next delegation.
 */
export class DelegationPlanner {
    settings;
    capabilities;
    llm;
    logger;
    /**
     * @param settings - current settings snapshot reader.
     * @param capabilities - live capability facts for pool routes.
     * @param llm - the LLM service, for the optional router call.
     * @param logger - diagnostic sink.
     */
    constructor(settings, capabilities, llm, logger) {
        this.settings = settings;
        this.capabilities = capabilities;
        this.llm = llm;
        this.logger = logger;
    }
    /**
     * Resolve one request.
     * @param request - the model's arguments.
     * @param signal - caller cancellation.
     * @returns the serving route and its fallback order.
     * @throws Error with an actionable message for an unusable request.
     */
    async plan(request, signal) {
        const settings = this.settings();
        const roleId = nonEmpty(request.role);
        const providerId = nonEmpty(request.provider);
        const modelId = nonEmpty(request.model);
        const requestedEffort = nonEmpty(request.reasoningEffort);
        const namedRoute = providerId !== undefined || modelId !== undefined;
        if (roleId !== undefined && namedRoute) {
            throw new Error('pass either `role` or `provider` + `model`, not both');
        }
        if (namedRoute) {
            if (providerId === undefined || modelId === undefined) {
                throw new Error('`provider` and `model` must be supplied together');
            }
            const base = { provider: providerId, model: modelId };
            const effort = requestedEffort ?? poolEntryOf(settings, base)?.reasoningEffort;
            const route = effort === undefined || effort.length === 0
                ? base
                : { ...base, reasoningEffort: effort };
            if (!indexPool(settings).has(routeKey(route))) {
                throw new Error(`${routeLabel(route)} is not in the operator's model pool; call list_model_roles for the models you may name`);
            }
            return { route, chain: this.directChain(settings, route), source: 'direct' };
        }
        if (requestedEffort !== undefined) {
            throw new Error('`reasoning_effort` requires `provider` and `model`');
        }
        const requestedRole = roleId
            ?? (settings.bindings.delegateDefault.kind === 'role' ? settings.bindings.delegateDefault.role : undefined);
        if (requestedRole === undefined || requestedRole.length === 0) {
            return { chain: [], source: 'inherit' };
        }
        const role = indexRoles(settings).get(requestedRole);
        if (role === undefined) {
            throw new Error(`unknown role "${requestedRole}"; call list_model_roles for the configured roles`);
        }
        if (role.chain.length === 0) {
            throw new Error(`role "${requestedRole}" has no members yet; the operator must fill it in the settings page`);
        }
        const facts = await this.capabilities.prepare(settings, signal);
        const byRule = selectByRules(role, request.prompt, facts);
        if (byRule !== undefined) {
            return {
                route: this.withPoolEffort(settings, byRule.member),
                chain: fallbackOrder(role, byRule.member).map(member => this.withPoolEffort(settings, member)),
                role: role.id,
                source: 'rule',
            };
        }
        if (settings.routing.aiEnabled) {
            const chosen = await askRouter({
                llm: this.llm,
                logger: this.logger,
                routing: settings.routing,
                roleId: role.id,
                prompt: request.prompt,
                candidates: this.candidates(settings, role.chain),
                signal,
            });
            if (chosen !== undefined) {
                return {
                    route: this.withPoolEffort(settings, chosen),
                    chain: fallbackOrder(role, chosen).map(member => this.withPoolEffort(settings, member)),
                    role: role.id,
                    source: 'ai',
                };
            }
        }
        const head = role.chain[0];
        if (head === undefined) {
            /* v8 ignore next -- guarded by the empty-chain check above. */
            throw new Error(`role "${requestedRole}" has no members yet`);
        }
        return {
            route: this.withPoolEffort(settings, head),
            chain: fallbackOrder(role, head).map(member => this.withPoolEffort(settings, member)),
            role: role.id,
            source: 'chain',
        };
    }
    /** Fill in the pool entry's reasoning effort, keeping any explicit member override. */
    withPoolEffort(settings, route) {
        const effort = settings.pool.find(entry => routeKey(entry) === routeKey(route))?.reasoningEffort
            ?? (route.reasoningEffort !== undefined && route.reasoningEffort.length > 0 ? route.reasoningEffort : undefined);
        if (effort === undefined || effort.length === 0)
            return route;
        return { ...route, reasoningEffort: effort };
    }
    /** Direct routes may walk the configured fallback role after the primary route. */
    directChain(settings, primary) {
        const order = [primary];
        if (!settings.routing.fallback)
            return order;
        const roleId = settings.routing.fallbackRole;
        if (roleId === undefined || roleId.length === 0)
            return order;
        const role = indexRoles(settings).get(roleId);
        if (role === undefined)
            return order;
        const seen = new Set([routeKey(primary)]);
        for (const member of role.chain) {
            const key = routeKey(member);
            if (seen.has(key))
                continue;
            seen.add(key);
            order.push(this.withPoolEffort(settings, member));
        }
        return order;
    }
    /** Describe the members for the router call. */
    candidates(settings, chain) {
        return chain.map((route) => {
            const entry = poolEntryOf(settings, route);
            return {
                route,
                label: entry?.label ?? '',
                description: entry?.description ?? '',
                declared: (entry?.capabilities ?? []).slice(),
            };
        });
    }
}
/** Treat an empty optional tool argument as omitted, as models often send `""`. */
function nonEmpty(value) {
    return value !== undefined && value.length > 0 ? value : undefined;
}
//# sourceMappingURL=plan.js.map