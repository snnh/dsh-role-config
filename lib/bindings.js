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
import { fallbackOrder, indexRoles } from './routing.js';
import { routeKey, routeLabel } from './settings.js';
/** The features this plugin binds today. */
export const BINDABLE_FEATURES = [
    {
        key: 'compact',
        modules: ['@deepseek-ai/dsh-compaction-basic'],
        fields: ['summarizationProvider', 'summarizationModel'],
        label: 'context compaction',
    },
    {
        key: 'sessionTitle',
        modules: ['@deepseek-ai/dsh-auxiliary-model/slot'],
        rowId: 'auxiliary-model-session-title',
        configShape: 'auxiliary-slot',
        effortField: 'reasoningEffort',
        label: 'session titles',
    },
    {
        key: 'timeline',
        modules: ['@deepseek-ai/dsh-auxiliary-model/slot'],
        rowId: 'auxiliary-model-timeline-report',
        configShape: 'auxiliary-slot',
        effortField: 'reasoningEffort',
        label: 'timeline reports',
    },
    {
        key: 'autoReview',
        modules: ['@deepseek-ai/dsh-auxiliary-model/slot'],
        rowId: 'auxiliary-model-auto-review',
        configShape: 'auxiliary-slot',
        effortField: 'reasoningEffort',
        label: 'auto review',
    },
];
/** Child rows a row's config carries, in either composition shape. */
function childRows(config) {
    if (Array.isArray(config))
        return config;
    if (typeof config === 'object' && config !== null && Array.isArray(config.plugins)) {
        return config.plugins;
    }
    return undefined;
}
/** Whether one row is the target module and enabled literally. */
function rowMatches(row, feature) {
    if (typeof row !== 'object' || row === null)
        return false;
    const candidate = row;
    if (typeof candidate.name !== 'string' || !feature.modules.includes(candidate.name) || rowDisabled(row))
        return false;
    return feature.rowId === undefined || candidate.id === feature.rowId;
}
/** Whether a row is literally switched off; expression-valued flags stay unknown. */
function rowDisabled(row) {
    return typeof row === 'object' && row !== null && row.disabled === true;
}
/** Visit every row in a row list and recursively its nested composition. */
function visitNestedRows(rows, feature, found) {
    for (const child of rows) {
        if (rowMatches(child, feature)) {
            found.push({
                index: found.length,
                id: typeof child.id === 'string' ? child.id : child.name,
                name: child.name,
                disabled: child.disabled,
                config: child.config,
            });
        }
        if (typeof child === 'object' && child !== null && !rowDisabled(child)) {
            collectNestedRows(child.config, feature, found);
        }
    }
}
/** Collect every matching nested row in a parent's config, in traversal order. */
function collectNestedRows(value, feature, found) {
    const children = childRows(value);
    if (children !== undefined)
        visitNestedRows(children, feature, found);
}
/** Whether one field already carries the desired string or an equivalent empty value. */
function fieldHolds(config, field, desired) {
    const existing = config[field];
    if (desired === undefined)
        return existing === undefined || existing === '';
    return existing === desired;
}
/** Whether the auxiliary-slot `model` value already selects the desired provider and model. */
function auxiliaryModelHolds(config, provider, model) {
    const existing = config.model;
    if (provider === undefined || model === undefined) {
        // A string model is an operator choice ('primary'/'auxiliary'), not a bound route.
        return existing === undefined || typeof existing === 'string';
    }
    if (typeof existing !== 'object' || existing === null || Array.isArray(existing))
        return false;
    const route = existing;
    return route.provider === provider && route.model === model;
}
/** Whether a row config already carries the desired provider, model, and effort. */
function fieldsHold(config, feature, provider, model, effort) {
    if ((feature.configShape ?? 'provider-model') === 'auxiliary-slot') {
        if (!auxiliaryModelHolds(config, provider, model))
            return false;
        if (provider === undefined || model === undefined)
            return true;
        if (feature.effortField === undefined || effort === undefined || effort.length === 0)
            return true;
        return fieldHolds(config, feature.effortField, effort);
    }
    else {
        const fields = feature.fields;
        /* v8 ignore next -- built-in provider-model features always declare their fields. */
        if (fields === undefined)
            return false;
        if (!fieldHolds(config, fields[0], provider) || !fieldHolds(config, fields[1], model))
            return false;
    }
    if (feature.effortField === undefined)
        return true;
    return fieldHolds(config, feature.effortField, effort !== undefined && effort.length > 0 ? effort : undefined);
}
/** Return one row config with the route and optional effort set or cleared. */
function updateFields(config, feature, provider, model, effort) {
    const current = typeof config === 'object' && config !== null && !Array.isArray(config)
        ? config
        : {};
    if (fieldsHold(current, feature, provider, model, effort))
        return config;
    const next = { ...current };
    if ((feature.configShape ?? 'provider-model') === 'auxiliary-slot') {
        if (provider === undefined || model === undefined) {
            delete next.model;
            if (feature.effortField !== undefined)
                delete next[feature.effortField];
        }
        else {
            next.model = { provider, model };
            if (feature.effortField !== undefined && effort !== undefined && effort.length > 0) {
                next[feature.effortField] = effort;
            }
        }
        return next;
    }
    else {
        const fields = feature.fields;
        /* v8 ignore next -- built-in provider-model features always declare their fields. */
        if (fields === undefined)
            return current;
        const [providerField, modelField] = fields;
        if (provider === undefined || model === undefined) {
            delete next[providerField];
            delete next[modelField];
        }
        else {
            next[providerField] = provider;
            next[modelField] = model;
        }
    }
    if (feature.effortField !== undefined) {
        if (effort === undefined || effort.length === 0)
            delete next[feature.effortField];
        else
            next[feature.effortField] = effort;
    }
    return next;
}
/** Rewrite the nth matching nested row's config inside one outer config value. */
function rewriteRows(rows, feature, targetIndex, provider, model, effort, cursor) {
    let changed = false;
    const nextRows = rows.map((child) => {
        let nextChild = child;
        if (rowMatches(child, feature)) {
            const index = cursor.seen++;
            if (index === targetIndex) {
                const nextConfig = updateFields(child.config, feature, provider, model, effort);
                if (nextConfig !== child.config) {
                    nextChild = { ...child, config: nextConfig };
                    changed = true;
                    cursor.changed = true;
                }
            }
        }
        if (typeof nextChild === 'object' && nextChild !== null && !rowDisabled(nextChild)) {
            const childConfig = nextChild.config;
            if (childConfig !== undefined) {
                const nextConfig = rewriteNested(childConfig, feature, targetIndex, provider, model, effort, cursor);
                if (nextConfig !== childConfig) {
                    nextChild = { ...nextChild, config: nextConfig };
                    changed = true;
                    cursor.changed = true;
                }
            }
        }
        return nextChild;
    });
    return changed ? nextRows : rows;
}
/** Rewrite the nth matching row inside a nested composition config. */
function rewriteNested(value, feature, targetIndex, provider, model, effort, cursor) {
    const children = childRows(value);
    if (children === undefined)
        return value;
    const nextRows = rewriteRows(children, feature, targetIndex, provider, model, effort, cursor);
    if (nextRows === children)
        return value;
    if (Array.isArray(value))
        return nextRows;
    return { ...value, plugins: nextRows };
}
/** Build one bindable row descriptor for a top-level or nested target. */
function bindableRow(entry, id, feature, target) {
    if (target.nestedIndex === undefined) {
        return {
            entry,
            id,
            feature,
            apply(current, provider, model, effort) {
                return updateFields(current, feature, provider, model, effort);
            },
        };
    }
    const nestedIndex = target.nestedIndex;
    return {
        entry,
        id,
        feature,
        apply(current, provider, model, effort) {
            const cursor = { seen: 0, changed: false };
            const next = rewriteNested(current, feature, nestedIndex, provider, model, effort, cursor);
            return cursor.changed ? next : current;
        },
    };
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
export function findBindableRows(ctx, feature, editor) {
    const loader = ctx.get('loader');
    if (loader === undefined)
        return [];
    const candidates = editor?.entries?.() ?? loader.entries();
    const rows = [];
    for (const entry of candidates) {
        const manifest = entry;
        const options = manifest.options;
        if (options === undefined)
            continue;
        if (manifest.fiber === undefined)
            continue;
        const rowId = typeof options.id === 'string' ? options.id : (typeof options.name === 'string' ? options.name : '(unnamed)');
        if (typeof options.name === 'string' && feature.modules.includes(options.name)
            && (feature.rowId === undefined || options.id === feature.rowId)) {
            rows.push(bindableRow(entry, rowId, feature, { config: options.config }));
        }
        const nested = [];
        collectNestedRows(options.config, feature, nested);
        for (const item of nested) {
            rows.push(bindableRow(entry, `${rowId}#${item.id}`, feature, { nestedIndex: item.index, config: item.config }));
        }
    }
    return rows;
}
/**
 * The target a function binding actually follows: its explicit role, else the
 * unified fast role when one is configured, else off.
 * @param settings - current settings snapshot.
 * @param key - function binding key.
 * @returns the effective binding target.
 */
export function effectiveBindingTarget(settings, key) {
    const explicit = settings.bindings[key];
    if (explicit?.kind === 'role')
        return explicit;
    const fast = settings.bindings.fast;
    if (fast?.kind === 'role')
        return fast;
    return indexRoles(settings).has('fast') ? { kind: 'role', role: 'fast' } : { kind: 'off' };
}
/**
 * The unified fast role, when one is configured explicitly or named `fast`.
 * @param settings - current settings snapshot.
 * @returns the fast role target, or undefined.
 */
export function fastBindingTarget(settings) {
    const fast = settings.bindings.fast;
    if (fast?.kind === 'role')
        return fast;
    return indexRoles(settings).has('fast') ? { kind: 'role', role: 'fast' } : undefined;
}
/**
 * Resolve the route a binding should write, preferring a member an adapter
 * currently serves and applying its pool route's reasoning effort.
 * @param settings - current settings snapshot.
 * @param capabilities - cached availability of pool routes.
 * @param target - the binding to resolve.
 * @returns the route to write, or undefined when the binding is off, the role
 * is missing or empty, or nothing can be written.
 */
export function resolveBindingRoute(settings, capabilities, target) {
    if (target.kind !== 'role')
        return undefined;
    const role = indexRoles(settings).get(target.role ?? '');
    if (role === undefined || role.chain.length === 0)
        return undefined;
    const order = fallbackOrder(role, role.chain[0]);
    const member = order.find(candidate => capabilities.available(candidate)) ?? role.chain[0];
    if (member === undefined)
        return undefined;
    const effort = settings.pool.find(entry => routeKey(entry) === routeKey(member))?.reasoningEffort
        ?? (member.reasoningEffort !== undefined && member.reasoningEffort.length > 0 ? member.reasoningEffort : undefined);
    return effort === undefined || effort.length === 0 ? member : { ...member, reasoningEffort: effort };
}
/**
 * Resolve the unified fast role with the live model route.
 * @param settings - current settings snapshot.
 * @param capabilities - cached availability of pool routes.
 * @returns the role id and its resolved route, or undefined when unconfigured.
 */
export function resolveFastRoute(settings, capabilities) {
    const target = fastBindingTarget(settings);
    if (target === undefined)
        return undefined;
    const route = resolveBindingRoute(settings, capabilities, target);
    if (route === undefined)
        return undefined;
    return { role: target.role ?? '', route };
}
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
export async function applyBindings(options) {
    const { ctx, settings, capabilities, warn } = options;
    const editor = ctx.get('configEditor');
    if (editor === undefined) {
        if (Object.values(settings.bindings).some(target => target?.kind === 'role')) {
            warn('function bindings need the config editor; the bound features keep their own default');
        }
        return;
    }
    for (const feature of BINDABLE_FEATURES) {
        const target = effectiveBindingTarget(settings, feature.key);
        const route = resolveBindingRoute(settings, capabilities, target);
        const rows = findBindableRows(ctx, feature, editor);
        for (const row of rows) {
            const current = row.entry?.options?.config;
            if (Object.is(row.apply(current, route?.provider, route?.model, route?.reasoningEffort), current))
                continue;
            try {
                await editor.edit(row.entry, (current) => {
                    const next = row.apply(current, route?.provider, route?.model, route?.reasoningEffort);
                    return next;
                });
            }
            catch (error) {
                warn('could not bind %s on row "%s": %s', feature.label, row.id, error instanceof Error ? error.message : String(error));
            }
        }
        if (target.kind === 'role' && route !== undefined && rows.length === 0) {
            warn('no editable row carries %s; the binding stays dormant', feature.label);
        }
        if (target.kind === 'role' && route === undefined && rows.length > 0) {
            warn('role "%s" bound to %s has no members; the feature keeps its own default', target.role ?? '', feature.label);
        }
    }
}
/** Render one binding for diagnostics. */
export function describeBinding(target, route) {
    if (target.kind !== 'role')
        return 'harness default';
    return route === undefined ? `role ${target.role ?? '(none)'} (unresolved)` : `role ${target.role ?? ''} -> ${routeLabel(route)}`;
}
//# sourceMappingURL=bindings.js.map