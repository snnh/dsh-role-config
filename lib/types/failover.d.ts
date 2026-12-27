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
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { LlmFailure, UserMessage } from '@deepseek-ai/dsh-llm';
import type { RouteMember } from './settings.ts';
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        /** Empty continuation that re-issues a failed top-level request on the next fallback route. */
        'role-config-fallback': {
            kind: 'retry';
            roleConfigFallback: true;
            from: string;
            to: string;
        };
    }
}
/** Minimal logger face. */
export interface FailoverLogger {
    /** Log one best-effort diagnostic. */
    warn(message: string, ...args: unknown[]): void;
}
/** Host settings the failover engine reads per failure. */
export interface FailoverOptions {
    /** Whether fallback is enabled at all. */
    enabled(): boolean;
    /** Whether an agent is a top-level session rather than a delegated child. */
    isTopLevel(agent: Agent): boolean;
    /** Logged fallback role and its chain, when one is configured. */
    fallbackRole(): {
        readonly role: string;
        readonly chain: readonly RouteMember[];
    } | undefined;
}
/** One pending continuation turn prepared for a failed top-level request. */
export interface PendingRetry {
    /** Role id used for diagnostics. */
    readonly role: string;
    /** Route whose request failed. */
    readonly from: RouteMember;
    /** Route selected for the continuation turn. */
    readonly to: RouteMember;
    /** Failure code that allowed fallback. */
    readonly failureCode: string;
}
/**
 * Whether a request failure may switch models.
 *
 * Authentication, quota, invalid-request, context-window, image, and model
 * output failures pin the route instead of failing over. HTTP 408/429/5xx
 * statuses also qualify for adapters with custom failure codes.
 * @param failure - normalized request failure.
 * @returns whether fallback may advance to the next candidate.
 */
export declare function isFallbackFailure(failure: Pick<LlmFailure, 'code' | 'status'>): boolean;
/** Track fallback candidates per agent. */
export declare class FailoverRegistry {
    private readonly logger;
    private readonly options;
    private readonly states;
    /**
     * @param logger - diagnostic sink.
     * @param options - live switches, top-level classification, and fallback role.
     */
    constructor(logger: FailoverLogger, options: FailoverOptions);
    /**
     * Remember one child's chain, so role diagnostics can describe it.
     * @param agent - the child agent the run published.
     * @param role - role that produced the plan.
     * @param chain - members in serving order.
     */
    track(agent: Agent, role: string, chain: readonly RouteMember[]): void;
    /**
     * Drop one agent's state (it settled, was disposed, or its chain was exhausted).
     * @param agent - the agent to forget.
     */
    forget(agent: Agent): void;
    /**
     * Whether this plugin recorded a child chain for the agent.
     * @param agent - the agent to inspect.
     * @returns whether a tracked role chain exists.
     */
    tracks(agent: Agent): boolean;
    /**
     * Whether an agent may receive an automatic continuation turn.
     * @param agent - the agent that became idle.
     * @returns whether it is a top-level session.
     */
    autoRetryEligible(agent: Agent): boolean;
    /**
     * Reset the candidate set when a new user round begins. The plugin's own
     * continuation messages carry `roleConfigFallback: true` and do not reset.
     * @param agent - the agent claiming the step messages.
     * @param messages - messages claimed for the proposed step.
     */
    noteStep(agent: Agent, messages: readonly UserMessage[]): void;
    /**
     * Record one terminal failure and, for a top-level session, prepare the next
     * candidate continuation turn.
     * @param agent - the failed agent.
     * @param failed - route that failed.
     * @param failure - normalized request failure.
     * @returns the pending continuation, when one was prepared.
     */
    registerFailure(agent: Agent, failed: RouteMember, failure: LlmFailure): PendingRetry | undefined;
    /**
     * Take the continuation prepared for one agent, clearing it.
     * @param agent - the agent becoming idle.
     * @returns the pending continuation, if any.
     */
    takePending(agent: Agent): PendingRetry | undefined;
    /**
     * Drop a pending continuation without using it.
     * @param agent - the agent to clear.
     */
    discardPending(agent: Agent): void;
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
export declare function installFailover(ctx: Context, registry: FailoverRegistry): void;
//# sourceMappingURL=failover.d.ts.map