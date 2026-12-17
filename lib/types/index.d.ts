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
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { PluginConfig, RoleConfigSettings } from './settings.ts';
export declare const name = "role-config";
export type { ModelRoleService, ResolvedModelRole } from './role-service.ts';
/** Services the apply body reads immediately. */
export declare const inject: string[];
/** Plugin configuration: every field is a live reference the Plugins page can edit. */
export type Config = PluginConfig;
/** The plugin's Config schema, exported for the Loader. */
export declare const Config: import("@deepseek-ai/schemastery").default<Partial<Record<string, unknown>>, PluginConfig>;
/** Read one detached settings snapshot from the live references. */
export declare function settingsSnapshot(config: Config): RoleConfigSettings;
/** Whether an agent is a top-level session's agent rather than a delegate. */
export declare function isTopLevel(agent: Agent): boolean;
/**
 * Mount the role-config plugin.
 * @param ctx - the plugin's Host context.
 * @param config - live configuration references.
 */
export declare function apply(ctx: Context, config: Config): void;
//# sourceMappingURL=index.d.ts.map