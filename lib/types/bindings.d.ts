/**
 * Function bindings: a harness feature that generates with its own model can
 * follow one of the operator's roles instead of the session's route.
 *
 * The binding writes the feature's own configuration fields (for example
 * `compaction-basic`'s `summarizationProvider` / `summarizationModel`) or the
 * shared `auxiliary-model-<task>` preference rows (`model`, optionally
 * `reasoningEffort`) and keeps them equal to the role's first currently
 * servable member. Features that accept an explicit effort receive the role
 * member's `reasoningEffort` too. Turning a binding off clears the fields,
 * restoring the feature's own default. When the unified fast role is
 * configured, an explicit off target follows it.
 *
 * Rows can live at the profile root or nested inside an editable preset row;
 * both are rewritten through the configuration editor so validation and
 * reconciliation stay with the Loader.
 *
 * @module @snnh/dsh-role-config/bindings
 */
import type { Context } from '@deepseek-ai/cordis';
import type { CapabilityDirectory } from './capabilities.ts';
import type { BindingTarget, RoleConfigSettings, RouteMember } from './settings.ts';
/** Keys of the built-in bindings whose rows this plugin writes. */
export type BindableFeatureKey = 'compact' | 'sessionTitle' | 'timeline' | 'autoReview';
/** How a bindable row stores its selected route. */
export type BindableConfigShape = 'provider-model' | 'auxiliary-slot';
/** One bindable feature: the rows it may live on and the fields it writes. */
export interface BindableFeature {
    /** Settings key of this binding. */
    readonly key: BindableFeatureKey;
    /** Module names that own the configuration row. */
    readonly modules: readonly string[];
    /** Exact row id when one module hosts several independent preferences. */
    readonly rowId?: string;
    /** Storage shape; omitted means separate provider and model fields. */
    readonly configShape?: BindableConfigShape;
    /** Provider/model field names for the provider-model shape, in that order. */
    readonly fields?: readonly [string, string];
    /** Optional reasoning-effort field written alongside the route when supported. */
    readonly effortField?: string;
    /** One sentence for diagnostics. */
    readonly label: string;
}
/** The features this plugin binds today. */
export declare const BINDABLE_FEATURES: readonly BindableFeature[];
/** One loader row a binding may write. */
export interface BindableRow {
    /** Loader entry the editor reconciles. */
    readonly entry: unknown;
    /** Row id, for diagnostics. */
    readonly id: string;
    /** Feature this row belongs to. */
    readonly feature: BindableFeature;
    /**
     * Derive the row config after pointing this target at one route, or
     * clearing the fields when the route is undefined. Returns `current` when
     * the desired values already hold.
     * @param current - current raw config the editor supplied.
     * @param provider - desired provider, or undefined to clear the pair.
     * @param model - desired model, or undefined to clear the pair.
     * @param effort - desired reasoning effort, or undefined to clear it.
     * @returns the next raw config, unchanged when already aligned.
     */
    apply(current: unknown, provider: string | undefined, model: string | undefined, effort: string | undefined): unknown;
}
/**
 * The config editor face this module needs (a subset of `ctx.configEditor`).
 */
export interface BindingEditor {
    /**
     * The rows this editor will accept an edit for: profile-level rows, unique by
     * id. Absent on an older harness, when the Loader's own list is used instead.
     */
    entries?(): readonly unknown[];
    /**
     * Validate, persist, and reconcile one row's next config.
     * @param entry - the Loader entry to edit.
     * @param change - derive the next raw config from the current and inherited ones.
     */
    edit(entry: never, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void>;
}
/**
 * Find the rows a binding may write.
 *
 * The candidate set is the config editor's own when it publishes one: that is
 * exactly what `edit()` accepts. A row outside it — a disabled one, or one a
 * group mounts beneath itself — is activated but uneditable, and offering it
 * would fail every reconcile with "no longer available" instead of leaving the
 * feature on its own default. The scan also descends into editable preset rows
 * so the shipped Web profile's nested compaction and title rows can be bound.
 *
 * @param ctx - the plugin's Host context (the Loader is read when present).
 * @param feature - the feature to look for.
 * @param editor - the config editor, when one is mounted.
 * @returns one row per editable target, outermost first.
 */
export declare function findBindableRows(ctx: Context, feature: BindableFeature, editor?: BindingEditor): BindableRow[];
/**
 * The target a function binding actually follows: its explicit role, else the
 * unified fast role when one is configured, else off.
 * @param settings - current settings snapshot.
 * @param key - function binding key.
 * @returns the effective binding target.
 */
export declare function effectiveBindingTarget(settings: RoleConfigSettings, key: BindableFeatureKey): BindingTarget;
/**
 * The unified fast role, when one is configured explicitly or named `fast`.
 * @param settings - current settings snapshot.
 * @returns the fast role target, or undefined.
 */
export declare function fastBindingTarget(settings: RoleConfigSettings): BindingTarget | undefined;
/**
 * Resolve the route a binding should write, preferring a member an adapter
 * currently serves and applying its pool route's reasoning effort.
 * @param settings - current settings snapshot.
 * @param capabilities - cached availability of pool routes.
 * @param target - the binding to resolve.
 * @returns the route to write, or undefined when the binding is off, the role
 * is missing or empty, or nothing can be written.
 */
export declare function resolveBindingRoute(settings: RoleConfigSettings, capabilities: CapabilityDirectory, target: BindingTarget): RouteMember | undefined;
/**
 * Resolve the unified fast role with the live model route.
 * @param settings - current settings snapshot.
 * @param capabilities - cached availability of pool routes.
 * @returns the role id and its resolved route, or undefined when unconfigured.
 */
export declare function resolveFastRoute(settings: RoleConfigSettings, capabilities: CapabilityDirectory): {
    role: string;
    route: RouteMember;
} | undefined;
/**
 * Bring every bindable row in line with the live settings.
 *
 * A row is written only when the fields it should carry differ from what it
 * holds, so a steady state costs no reconciliation. A row that is absent, a
 * missing editor, or a failing write is reported and skipped: the feature
 * keeps its own default rather than blocking anything else.
 *
 * @param options.ctx - the plugin's Host context.
 * @param options.settings - current settings snapshot.
 * @param options.capabilities - cached availability of pool routes.
 * @param options.warn - operator-facing diagnostic sink.
 */
export declare function applyBindings(options: {
    ctx: Context;
    settings: RoleConfigSettings;
    capabilities: CapabilityDirectory;
    warn: (message: string, ...args: unknown[]) => void;
}): Promise<void>;
/** Render one binding for diagnostics. */
export declare function describeBinding(target: BindingTarget, route: RouteMember | undefined): string;
//# sourceMappingURL=bindings.d.ts.map