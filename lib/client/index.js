/**
 * The Role Config page, browser half: the pool, the role presets with their
 * chains and routing rules, and the switches, over one settings namespace on
 * the Plugins page.
 *
 * The page registers while the Host serves `role-config`, and the Host side
 * registers that namespace itself, so the page exists exactly when its
 * settings do.
 *
 * @module @snnh/dsh-role-config/client
 */
import { ROLE_CONFIG_NS, ROW_CONFIG_KEY, RoleConfigPageController } from './controller.js';
import { RoleConfigPage } from './RoleConfigPage.js';
import { en, zh } from './locales.js';
/** Dictionary namespace owned by this plugin. */
export const NS = 'settings.role-config';
/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'remote', 'remote.models', 'configForms'];
/**
 * Mount the Role Config page while the Host serves its namespace.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx) {
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'role-config: dictionaries');
    const controller = new RoleConfigPageController(ctx.configForms.get(ROLE_CONFIG_NS), ctx);
    ctx.effect(() => () => { controller.dispose(); }, 'role-config: settings subscription');
    const face = controller.inject();
    ctx.effect(() => {
        const disposers = [
            ctx.remote.$on('settings/document-updated', () => { void controller.loadCatalog(); }),
            ctx.remote.$on('llm/adapters-updated', () => { void controller.loadCatalog(); }),
            ctx.on('connection/reset', () => { void controller.loadCatalog(); }),
        ];
        return () => { for (const dispose of disposers)
            dispose(); };
    }, 'role-config: catalog invalidations');
    ctx.effect(() => ctx.configForms.whileServed([ROLE_CONFIG_NS], () => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
        name: 'plugins.row.config',
        key: ROW_CONFIG_KEY,
        locale: NS,
        inject: () => face,
    }, RoleConfigPage))), 'role-config: page');
}
//# sourceMappingURL=index.js.map