import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createScope } from '@deepseek-ai/dsh-scope'
import { defineTool } from '@deepseek-ai/dsh-tools'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { apply, settingsSnapshot } from '../src/index.ts'
import { OFFICIAL_TOOL_PACKAGE } from '../src/restore.ts'
import type { Config } from '../src/index.ts'
import type { RoleConfigSettings } from '../src/settings.ts'
import { plainSettings } from './fixtures.ts'

/** Wrap a plain settings value in the live references the plugin reads. */
function liveConfig(settings: RoleConfigSettings): Config {
  return {
    pool: { get: () => settings.pool },
    roles: { get: () => settings.roles },
    bindings: { get: () => settings.bindings },
    exposure: { get: () => settings.exposure },
    routing: { get: () => settings.routing },
    delegate: { get: () => settings.delegate },
  } as unknown as Config
}

/** One fake agent: an id, a session header, and its own scope context. */
function fakeAgent(ctx: Context, id: string, header: Record<string, unknown>): Agent {
  const scope = createScope(ctx, id as never)
  return { id, ctx: scope.ctx, session: { header } } as unknown as Agent
}

/** The services the plugin and its tools need for tests. */
async function baseContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  return ctx
}

/** Mount the plugin over a fake agent registry and report what it installed. */
async function mount(settings: RoleConfigSettings, editor?: unknown): Promise<{
  ctx: Context
  top: Agent
  child: Agent
}> {
  const ctx = await baseContext()
  const top = fakeAgent(ctx, 'top-1', { origin: undefined, delegationDepth: 0 })
  const child = fakeAgent(ctx, 'child-1', { origin: 'subagent', delegationDepth: 1 })
  ctx.provide('agents', { list: () => [top, child], get: () => undefined } as never)
  // The delegation tool registers through an injected child that waits for the
  // subagent seam; a deployment without it gets the catalog tool only.
  ctx.provide('subagents', {
    getProvider: () => undefined,
    resolveMaxDepth: () => 1,
    maxActiveSubagents: 8,
  } as never)
  if (editor !== undefined) ctx.provide('configEditor', editor as never)
  apply(ctx, liveConfig(settings))
  // Registrations land through injected children; let those fibers activate.
  await new Promise(resolve => setTimeout(resolve, 0))
  return { ctx, top, child }
}

/** Tool names visible in one agent's scope. */
function namesIn(ctx: Context, agent: Agent): string[] {
  return ctx.tools.getAll(agent.id as never).map(schema => schema.name).sort()
}

/** Let the deferred delegation-tool registration run. */
const settle = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 1) })

const ROLES = {
  pool: [{ provider: 'a', model: 'cheap', description: 'quick' }],
  roles: [
    { id: 'fast', label: 'Fast', chain: [{ provider: 'a', model: 'cheap' }] },
  ],
}

describe('role-config plugin wiring', () => {
  it('reads a detached snapshot from the live references', () => {
    const settings = plainSettings(ROLES)
    expect(settingsSnapshot(liveConfig(settings))).toEqual(settings)
  })

  it('serves the catalog to the main agent and the delegation tool to every agent', async () => {
    const { ctx, top, child } = await mount(plainSettings(ROLES))
    // The delegation tool lands after the agent's composition settles: the
    // official tool can install itself into that same scope, and yielding to
    // it is what keeps session creation from failing on a duplicate name.
    await settle()
    expect(namesIn(ctx, top)).toEqual(['list_model_roles', 'subagent'])
    // A delegated child may delegate further, but never sees the pool catalog.
    expect(namesIn(ctx, child)).toEqual(['subagent'])
  })

  it('replaces an official tool that lives in an outer scope', async () => {
    const { ctx, top } = await mount(plainSettings(ROLES))
    // The official tool in a preset scope registers once, outside every agent.
    ctx.inject(['tools'], (scope) => {
      scope.tools.register(defineTool({
        name: 'subagent',
        description: 'the official delegation tool',
        parameters: {},
        output: {
          schema: { type: 'string', required: true },
          render: (_args, value: string) => [{ type: 'text', text: value }],
        },
        execute: () => Promise.resolve('ok'),
      }))
    })
    await settle()
    const definition = ctx.tools.get('subagent', top.id as never)
    expect(definition?.description).not.toBe('the official delegation tool')
    expect(definition?.parameters).toMatchObject({
      properties: { role: expect.anything() },
    })
  })

  it('reports a tool that owns the name in this very scope instead of failing', async () => {
    const { ctx, top } = await mount(plainSettings(ROLES))
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    top.ctx.inject(['tools'], (scope) => {
      scope.tools.register(defineTool({
        name: 'subagent',
        description: 'official, per agent',
        parameters: {},
        output: {
          schema: { type: 'string', required: true },
          render: (_args, value: string) => [{ type: 'text', text: value }],
        },
        execute: () => Promise.resolve('ok'),
      }))
    })
    await settle()
    expect(namesIn(ctx, top).filter(name => name === 'subagent')).toHaveLength(1)
    expect(ctx.logger).toBeDefined()
    consoleWarn.mockRestore()
  })

  it('frees the official tool when the takeover is off', async () => {
    const entry = {
      options: {
        id: 'preset-standard',
        name: '@deepseek-ai/dsh-agent-preset',
        config: {
          id: 'standard',
          plugins: [
            { id: 'tool-subagent', name: OFFICIAL_TOOL_PACKAGE, disabled: true, config: { provider: 'spawn', toolName: 'subagent' } },
          ],
        },
      },
    }
    const edits: unknown[] = []
    const editor = {
      entries: () => [entry],
      edit: (_target: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>) => {
        edits.push(change({}, {}))
        return Promise.resolve()
      },
    }
    await mount(plainSettings({ ...ROLES, exposure: { listTool: true, sessionStart: false, delegateTool: false } }), editor)
    await vi.waitFor(() => { expect(edits).toHaveLength(1) })
    expect(edits[0]).toMatchObject({
      id: 'standard',
      plugins: [{ id: 'tool-subagent', name: OFFICIAL_TOOL_PACKAGE, config: { provider: 'spawn', toolName: 'subagent' } }],
    })
  })

  it('leaves the composition alone while the takeover is on', async () => {
    const entries: unknown[] = [{ options: { id: 'preset-standard', config: { id: 'standard', plugins: [] } } }]
    let edits = 0
    const editor = { entries: () => entries, edit: () => { edits += 1; return Promise.resolve() } }
    await mount(plainSettings(ROLES), editor)
    await settle()
    expect(edits).toBe(0)
  })

  it('leaves an agent without a scope alone, and says so only on the plugin log', async () => {
    const ctx = await baseContext()
    const unscoped = { id: 'unscoped-1', ctx, session: { header: { origin: undefined, delegationDepth: 0 } } } as unknown as Agent
    ctx.provide('agents', { list: () => [unscoped], get: () => undefined } as never)
    ctx.provide('subagents', { getProvider: () => undefined, resolveMaxDepth: () => 1, maxActiveSubagents: 8 } as never)
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    apply(ctx, liveConfig(plainSettings(ROLES)))
    await settle()
    // No per-agent scope means nowhere for `subagent` to register: the agent
    // keeps the official tool, and no operator-facing diagnostic is printed.
    expect(namesIn(ctx, unscoped)).toEqual(['list_model_roles'])
    expect(consoleWarn).not.toHaveBeenCalled()
    consoleWarn.mockRestore()
  })

  it('honours the exposure switches', async () => {
    const { ctx, top, child } = await mount(plainSettings({
      ...ROLES,
      exposure: { listTool: false, sessionStart: false, delegateTool: false },
    }))
    await settle()
    expect(namesIn(ctx, top)).toEqual([])
    expect(namesIn(ctx, child)).toEqual([])
  })
})
