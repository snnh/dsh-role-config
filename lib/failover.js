/**
 * Fallback for model requests on DSH 0.4.
 *
 * DSH fixes `provider`, `model`, and reasoning effort when a step begins; a
 * plugin cannot change them inside a failed step's retry, and a failed child
 * turn settles its activation immediately. The public-seam fallback therefore
 * applies to top-level sessions: when the provider's own retries are exhausted
 * on a recoverable failure, the plugin advances along the configured role
 * chain, selects the next route, and asks the agent to continue with an empty
 * retry message. The continuation is a new turn, so its request header,
 * assistant message source, token accounting, and session replay all record
 * the model that actually served it.
 *
 * The engine only walks forward through the configured chain, tries each
 * candidate at most once per user round, never overrides a concurrent user
 * model switch or queued input, and lets the original failure stand when the
 * chain is exhausted. Delegated children are tracked for diagnostics but
 * cannot auto-retry under this seam (see README limitations).
 *
 * @module @snnh/dsh-role-config/failover
 */
import { createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import { routeKey, routeLabel } from './settings.js';
/** Failure codes that represent a recoverable provider/transport outage. */
const RECOVERABLE_FAILURES = new Set([
    'RATE_LIMIT',
    'SERVER',
    'TIMEOUT',
    'TRANSPORT',
    'STREAM_CLOSED',
]);
/**
 * Whether a request failure may switch models.
 *
 * Authentication, quota, invalid-request, context-window, image, and model
 * output failures pin the route instead of failing over. HTTP 408/429/5xx
 * statuses also qualify for adapters with custom failure codes.
 * @param failure - normalized request failure.
 * @returns whether fallback may advance to the next candidate.
 */
export function isFallbackFailure(failure) {
    if (RECOVERABLE_FAILURES.has(failure.code))
        return true;
    const status = failure.status;
    return status === 408 || status === 429 || (status !== undefined && status >= 500 && status < 600);
}
/** Track fallback candidates per agent. */
export class FailoverRegistry {
    logger;
    options;
    states = new WeakMap();
    /**
     * @param logger - diagnostic sink.
     * @param options - live switches, top-level classification, and fallback role.
     */
    constructor(logger, options) {
        this.logger = logger;
        this.options = options;
    }
    /**
     * Remember one child's chain, so role diagnostics can describe it.
     * @param agent - the child agent the run published.
     * @param role - role that produced the plan.
     * @param chain - members in serving order.
     */
    track(agent, role, chain) {
        if (chain.length < 2)
            return;
        const first = chain[0];
        if (first === undefined)
            return;
        this.states.set(agent, {
            role,
            chain,
            index: 0,
            attempted: new Set([routeKey(first)]),
        });
    }
    /**
     * Drop one agent's state (it settled, was disposed, or its chain was exhausted).
     * @param agent - the agent to forget.
     */
    forget(agent) {
        this.states.delete(agent);
    }
    /**
     * Whether this plugin recorded a child chain for the agent.
     * @param agent - the agent to inspect.
     * @returns whether a tracked role chain exists.
     */
    tracks(agent) {
        return this.states.has(agent);
    }
    /**
     * Whether an agent may receive an automatic continuation turn.
     * @param agent - the agent that became idle.
     * @returns whether it is a top-level session.
     */
    autoRetryEligible(agent) {
        return this.options.isTopLevel(agent);
    }
    /**
     * Reset the candidate set when a new user round begins. The plugin's own
     * continuation messages carry `roleConfigFallback: true` and do not reset.
     * @param agent - the agent claiming the step messages.
     * @param messages - messages claimed for the proposed step.
     */
    noteStep(agent, messages) {
        const state = this.states.get(agent);
        if (state === undefined)
            return;
        const newRound = messages.some((message) => {
            if (message.source.kind === 'user' && message.content.length > 0)
                return true;
            if (message.source.kind !== 'retry')
                return false;
            return message.source.roleConfigFallback !== true;
        });
        if (!newRound)
            return;
        state.attempted.clear();
        state.pending = undefined;
        if (state.chain !== undefined && state.chain[0] !== undefined) {
            state.index = 0;
            state.attempted.add(routeKey(state.chain[0]));
        }
    }
    /**
     * Record one terminal failure and, for a top-level session, prepare the next
     * candidate continuation turn.
     * @param agent - the failed agent.
     * @param failed - route that failed.
     * @param failure - normalized request failure.
     * @returns the pending continuation, when one was prepared.
     */
    registerFailure(agent, failed, failure) {
        if (!this.options.enabled() || !isFallbackFailure(failure))
            return undefined;
        if (this.options.isTopLevel(agent)) {
            const fallback = this.options.fallbackRole();
            if (fallback === undefined || fallback.chain.length === 0)
                return undefined;
            let state = this.states.get(agent);
            if (state === undefined || state.role !== fallback.role) {
                state = { role: fallback.role, index: 0, attempted: new Set() };
                this.states.set(agent, state);
            }
            const failedKey = routeKey(failed);
            state.attempted.add(failedKey);
            const next = fallback.chain.find(member => {
                const key = routeKey(member);
                return key !== failedKey && !state.attempted.has(key);
            });
            if (next === undefined) {
                state.pending = undefined;
                this.logger.warn('role "%s" exhausted its fallback chain at %s; the failure stands', fallback.role, routeLabel(failed));
                return undefined;
            }
            state.attempted.add(routeKey(next));
            const pending = {
                role: fallback.role,
                from: failed,
                to: next,
                failureCode: failure.code,
            };
            state.pending = pending;
            this.logger.warn('role "%s": %s failed with %s; retrying on %s in a continuation turn', fallback.role, routeLabel(failed), failure.code, routeLabel(next));
            return pending;
        }
        const state = this.states.get(agent);
        if (state === undefined || state.chain === undefined)
            return undefined;
        const previous = state.chain[state.index];
        const next = state.chain[state.index + 1];
        if (next === undefined) {
            this.logger.warn('role "%s" exhausted its chain at %s; the failure stands', state.role ?? '(unknown)', previous === undefined ? '(unknown)' : routeLabel(previous));
            return undefined;
        }
        state.index += 1;
        this.logger.warn('role "%s" failed on %s; a delegated child cannot switch models inside one failed step on DSH 0.4, '
            + 'so the failure stands (next candidate would be %s)', state.role ?? '(unknown)', previous === undefined ? '(unknown)' : routeLabel(previous), routeLabel(next));
        return undefined;
    }
    /**
     * Take the continuation prepared for one agent, clearing it.
     * @param agent - the agent becoming idle.
     * @returns the pending continuation, if any.
     */
    takePending(agent) {
        const state = this.states.get(agent);
        const pending = state?.pending;
        if (state === undefined || pending === undefined)
            return undefined;
        state.pending = undefined;
        return pending;
    }
    /**
     * Drop a pending continuation without using it.
     * @param agent - the agent to clear.
     */
    discardPending(agent) {
        const state = this.states.get(agent);
        if (state !== undefined)
            state.pending = undefined;
    }
}
/** Read the route the failed request actually used. */
function failedRouteOf(agent, provider) {
    const header = agent.session.requestHeader();
    if (header !== undefined && header.config.provider === provider) {
        return { provider: header.config.provider, model: header.config.model };
    }
    const current = agent.model.current();
    if (current === undefined)
        return undefined;
    return { provider: current.provider, model: current.model };
}
/**
 * Install the fallback listeners.
 *
 * Downstream request-finish listeners (provider retry policy, image offload)
 * run first; fallback acts only when nobody owns the failure. A prepared
 * continuation is selected and submitted on the agent's idle transition, so
 * the failed turn settles normally before the new turn starts.
 *
 * @param ctx - the plugin's Host context.
 * @param registry - the per-agent fallback state.
 */
export function installFailover(ctx, registry) {
    ctx.on('agent/pre-step', async (payload, next) => {
        registry.noteStep(payload.agent, payload.messages);
        return next();
    });
    ctx.on('agent/request-finish', async (payload, next) => {
        const downstream = await next();
        if (downstream !== undefined)
            return downstream;
        const { reason } = payload;
        if (reason.kind !== 'error' && reason.kind !== 'aborted')
            return undefined;
        if (!isFallbackFailure(reason.failure))
            return undefined;
        const failed = failedRouteOf(payload.agent, payload.config.provider);
        if (failed === undefined)
            return undefined;
        registry.registerFailure(payload.agent, failed, reason.failure);
        return undefined;
    });
    ctx.on('agent/status', ({ agent, status }) => {
        if (status !== 'idle')
            return;
        queueMicrotask(() => {
            if (agent.status !== 'idle') {
                registry.discardPending(agent);
                return;
            }
            const pending = registry.takePending(agent);
            if (pending === undefined)
                return;
            if (!registry.autoRetryEligible(agent))
                return;
            const ending = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end');
            if (ending?.type !== 'turn/end' || ending.data.reason.kind !== 'error'
                || !isFallbackFailure(ending.data.reason.error))
                return;
            const current = agent.model.current();
            if (current !== undefined && (current.provider !== pending.from.provider || current.model !== pending.from.model)) {
                return;
            }
            const inbox = agent.inbox;
            if (inbox.nextTurn.length > 0 || inbox.nextStep.length > 0) {
                ctx.logger.warn('role-config: skipped fallback retry for %s because input is already queued', agent.id);
                return;
            }
            try {
                agent.model.select({
                    provider: pending.to.provider,
                    model: pending.to.model,
                    ...pending.to.reasoningEffort === undefined || pending.to.reasoningEffort.length === 0
                        ? {}
                        : { reasoningEffort: ReasoningEffortId(pending.to.reasoningEffort) },
                });
                agent.followup(createUserMessage({
                    content: [],
                    source: {
                        kind: 'retry',
                        roleConfigFallback: true,
                        from: routeLabel(pending.from),
                        to: routeLabel(pending.to),
                    },
                }));
            }
            catch (error) {
                ctx.logger.warn('role-config: could not start the fallback continuation for %s: %s', agent.id, error instanceof Error ? error.message : String(error));
            }
        });
    });
}
//# sourceMappingURL=failover.js.map