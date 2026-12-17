/**
 * The delegation tool: the model's only way to start a subagent here.
 *
 * It is registered under the official tool's own name and replaces it for
 * every agent at the nearer agent scope. Its parameter surface mirrors the
 * current official tool — `description`, optional `name`, and `prompt` — and
 * adds the two ways this plugin decides a route: `role` (the operator's rules
 * pick the model) and `provider` + `model` (the model names a pool member
 * directly). Explicit routes may also carry `reasoning_effort`.
 *
 * Like the official tool, it starts an independently managed activation and
 * immediately returns the child's name; the runtime delivers the completion
 * notice. Agent Teams therefore use the same routed delegation path.
 *
 * @module @snnh/dsh-role-config/tools/delegate
 */
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import { scopeOf } from '@deepseek-ai/dsh-scope';
import { parentAgentOptionsForDelegation } from '@deepseek-ai/dsh-subagent';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { routeLabel } from '../settings.js';
/** Shared delegation guidance section matching the official tool. */
const DELEGATION_SECTION = 'tool:subagent';
/** Delegation tool description. */
const TOOL_DESCRIPTION = 'Delegate a self-contained task to a subagent (a separate agent that works in its own context) '
    + 'to offload focused, independent work — research, a scoped implementation, an analysis — so it '
    + 'does not consume this conversation\'s context. The subagent returns its result, not its '
    + 'intermediate steps. Pick the delegate with `role` (the operator\'s routing rules choose the '
    + 'model) or with an explicit `provider` and `model` from list_model_roles. This tool starts an '
    + 'independently managed subagent and immediately returns its name. If you are still online when it '
    + 'finishes, the runtime automatically delivers its completion notice. Use `send_message` to steer '
    + 'it while running or continue its conversation after it finishes.';
/** Prompt wording matching {@link TOOL_DESCRIPTION}. */
const PROMPT_DESCRIPTION = 'The complete, self-contained task for the subagent. It does not share this conversation\'s '
    + 'context, so include everything it needs.';
/**
 * Register the delegation tool on one scope.
 * @param ctx - the tool-hosting context (an agent scope).
 * @param deps - settings, planner, failover registry, diagnostics.
 * @returns the registration disposer.
 */
export function registerDelegateTool(ctx, deps) {
    const settings = deps.settings();
    const tool = defineTool({
        name: settings.delegate.toolName,
        host: 'independent',
        guidance: {
            section: DELEGATION_SECTION,
            order: 'TOOL_SUBAGENT',
            retirement: 'The subagent delegation tools are no longer available. Their instructions no longer apply.',
            text: available => `Start independent delegations with ${available.map(name => `\`${name}\``).join(' or ')} together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is ${ctx.subagents.maxActiveSubagents}. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving your final answer.`,
        },
        description: TOOL_DESCRIPTION,
        parameters: {
            description: {
                type: 'string',
                required: true,
                description: 'A short (3-5 word) description of the delegated task, for display. '
                    + "Use the language of the user's current request.",
            },
            name: {
                type: 'string',
                description: 'Optional short name for the subagent, unique among the subagents you create: lower-case letters, '
                    + 'digits, and hyphens, starting with a letter, at most 32 characters; lead is reserved for the root agent. '
                    + 'Omitted names default to agent-1, agent-2, and so on.',
            },
            prompt: {
                type: 'string',
                required: true,
                description: PROMPT_DESCRIPTION,
            },
            role: {
                type: 'string',
                description: 'Role preset id from list_model_roles. The operator\'s routing rules choose the '
                    + 'model behind it, including on failure. Omit when naming a provider and model directly.',
            },
            provider: {
                type: 'string',
                description: 'Provider route of a pool model, supplied together with `model`.',
            },
            model: {
                type: 'string',
                description: 'Pool model id advertised by list_model_roles, supplied together with `provider`.',
            },
            reasoning_effort: {
                type: 'string',
                description: 'Reasoning effort id for a direct `provider` + `model` route. Omit to use the pool model\'s default effort.',
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    kind: { type: 'string', required: true, const: 'activation' },
                    name: { type: 'string', required: true },
                },
            },
            render: (_args, value) => [{ type: 'text', text: `started subagent ${value.name}` }],
            presentationMeta: (_args, value) => ({ kind: value.kind, name: value.name }),
        },
        // Children mutate their own sessions; the only parent-owned write is the
        // synchronous catalog append, exactly as the official tool notes.
        isConcurrencySafe: () => true,
        async execute(args, exec) {
            const parent = exec.agent;
            if (!parent)
                throw new Error('the delegation tool requires a calling agent');
            const current = deps.settings();
            const providerName = current.delegate.provider;
            const provider = ctx.subagents.getProvider(providerName);
            if (provider === undefined) {
                throw new Error(`subagent provider "${providerName}" is not registered; load its provider plugin `
                    + 'or point `delegate.provider` at one that is');
            }
            const plan = await deps.planner.plan({
                prompt: args.prompt,
                ...args.role === undefined ? {} : { role: args.role },
                ...args.provider === undefined ? {} : { provider: args.provider },
                ...args.model === undefined ? {} : { model: args.model },
                ...args.reasoning_effort === undefined ? {} : { reasoningEffort: args.reasoning_effort },
            }, exec.signal);
            if (plan.route !== undefined)
                await preflightRoute(ctx, plan.route, exec.signal);
            // The parent's effort belongs to the parent's model; a route the
            // operator's rules chose keeps the child model's own default unless the
            // route names an explicit effort.
            const { reasoningEffort: _parentEffort, ...parentOptions } = parentAgentOptionsForDelegation(parent);
            const childOptions = plan.route === undefined
                ? undefined
                : {
                    ...parentOptions,
                    provider: plan.route.provider,
                    model: plan.route.model,
                    ...plan.route.reasoningEffort === undefined || plan.route.reasoningEffort.length === 0
                        ? {}
                        : { reasoningEffort: ReasoningEffortId(plan.route.reasoningEffort) },
                };
            const maxDepth = ctx.subagents.resolveMaxDepth(undefined);
            const request = {
                prompt: [{ type: 'text', text: args.prompt }],
                parent,
                ...childOptions === undefined ? {} : { agentOptions: childOptions },
                ...maxDepth === undefined ? {} : { maxDepth },
            };
            const started = await ctx.subagents.startActivation({
                provider: providerName,
                label: args.description,
                ...args.name === undefined ? {} : { name: args.name },
                ...request,
                signal: exec.signal,
                delivery: 'parent',
            });
            // Track the live child for diagnostics and for the shared failover state.
            const child = ctx.get('agents')?.get(started.childId);
            const primary = plan.route ?? plan.chain[0];
            if (child !== undefined && plan.chain.length > 1 && primary !== undefined) {
                deps.failover.track(child, plan.role ?? `direct:${routeLabel(primary)}`, plan.chain);
            }
            return { kind: 'activation', name: started.name };
        },
    });
    const scope = scopeOf(ctx);
    if (scope === undefined) {
        throw new Error('role-config: the delegation tool needs a scoped context (agent.ctx)');
    }
    return ctx.tools.register(tool);
}
/** Fail a delegation whose route no adapter can serve, before a child exists. */
async function preflightRoute(ctx, route, signal) {
    const llm = ctx.get('llm');
    if (llm === undefined)
        return;
    try {
        await llm.resolveModelInfo(route.provider, route.model, signal);
    }
    catch (error) {
        throw new Error(`cannot route to ${routeLabel(route)}: ${error instanceof Error ? error.message : String(error)}`);
    }
}
//# sourceMappingURL=delegate.js.map