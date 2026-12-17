import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { createScope } from '@deepseek-ai/dsh-scope'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { CapabilityDirectory } from '../src/capabilities.ts'
import { FailoverRegistry } from '../src/failover.ts'
import { DelegationPlanner } from '../src/plan.ts'
import { registerDelegateTool } from '../src/tools/delegate.ts'
import type { RoleConfigSettings } from '../src/settings.ts'
import { plainSettings } from './fixtures.ts'

const SIGNAL = new AbortController().signal
let counter = 0

/** What one fake child run captured. */
interface StartedRun {
  readonly providerName: string
  readonly label: string
  readonly name?: string
  readonly prompt: unknown
  readonly parent: unknown
  readonly agentOptions: unknown
  readonly maxDepth: unknown
  readonly delivery: string
}

/** A parent agent: route options plus a session the tool may read. */
function parentAgent(): Agent {
  const options = { provider: 'p', model: 'parent-model' }
  return {
    id: 'parent-1',
    options,
    model: { current: () => options, select: () => undefined },
    session: { requestHeader: () => undefined },
  } as unknown as Agent
}

/** Mount the real tool runtime over fake subagent and agent services. */
async function harness(settings: RoleConfigSettings, options: { jobs?: boolean } = {}): Promise<{
  ctx: Context
  started: StartedRun[]
  child: Agent
  definition: { execute(args: unknown, exec: ToolRunContext): Promise<unknown> }
  failover: FailoverRegistry
  scopeKey: never
}> {
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  const started: StartedRun[] = []
  const child = { id: 'child-1' } as unknown as Agent
  ctx.provide('subagents', {
    getProvider: (name: string) => (name === 'spawn' ? { name: 'spawn' } : undefined),
    resolveMaxDepth: () => 1,
    maxActiveSubagents: 8,
    startActivation: (spec: {
      provider: string
      label: string
      name?: string
      prompt: unknown
      parent: unknown
      agentOptions?: unknown
      maxDepth?: unknown
      delivery: string
    }) => {
      started.push({
        providerName: spec.provider,
        label: spec.label,
        ...spec.name === undefined ? {} : { name: spec.name },
        prompt: spec.prompt,
        parent: spec.parent,
        agentOptions: spec.agentOptions,
        maxDepth: spec.maxDepth,
        delivery: spec.delivery,
      })
      return Promise.resolve({
        childId: 'child-1',
        name: spec.name ?? 'agent-1',
        result: Promise.resolve({ output: [{ type: 'text', text: 'done' }], stopReason: 'completed' }),
        dispose: () => Promise.resolve(),
      })
    },
  } as never)
  // The seam hands out the child's id; the plugin resolves the live Agent for
  // the operator's failover chain, exactly as the running harness does.
  ctx.provide('agents', { get: (id: string) => (id === 'child-1' ? child : undefined) } as never)
  if (options.jobs === true) {
    ctx.provide('jobs', {
      start: (spec: { kind: string; label: string; owner: string }) => `job-${spec.kind}-${spec.owner}`,
    } as never)
  }
  const planner = new DelegationPlanner(() => settings, new CapabilityDirectory(undefined), undefined, { warn: () => undefined })
  const failover = new FailoverRegistry({ warn: () => undefined }, {
    enabled: () => settings.routing.fallback,
    isTopLevel: () => false,
    fallbackRole: () => undefined,
  })
  const scopeKey = 'agent-scope-1' as never
  const scope = createScope(ctx, scopeKey)
  // Register the way the plugin does: through the agent scope's injected
  // child, which is what carries the `tools` service.
  let found: { execute(args: unknown, exec: ToolRunContext): Promise<unknown> } | undefined
  const ready = new Promise<void>((resolve) => {
    scope.ctx.inject(['tools', 'subagents'], (toolCtx) => {
      registerDelegateTool(toolCtx, {
        settings: () => settings,
        planner,
        failover,
        warn: () => undefined,
      })
      found = toolCtx.tools.get(settings.delegate.toolName, scopeKey) as typeof found
      resolve()
    })
  })
  await ready
  if (found === undefined) throw new Error('delegation tool did not register')
  return { ctx, started, child, definition: found, failover, scopeKey }
}

/** Call the tool body the way the registry would. */
function call(
  definition: { execute(args: unknown, exec: ToolRunContext): Promise<unknown> },
  args: Record<string, unknown>,
  agent = parentAgent(),
): Promise<unknown> {
  return definition.execute(args, {
    signal: SIGNAL,
    callId: ToolCallId(`call-${++counter}`),
    name: 'subagent',
    arguments: args,
    agent,
  } as unknown as ToolRunContext)
}

const ROLES = {
  roles: [
    {
          id: 'fast',
          label: 'Fast',
          chain: [{ provider: 'a', model: 'cheap' }, { provider: 'a', model: 'fallback' }],
        },
  ],
  pool: [
    { provider: 'a', model: 'cheap', description: 'quick' },
    { provider: 'a', model: 'fallback', description: 'backup' },
  ],
}

describe('role-config delegation tool', () => {
  it('registers under the official name with the current activation surface plus role and route', async () => {
    const settings = plainSettings(ROLES)
    const { ctx, scopeKey } = await harness(settings)
    const schema = ctx.tools.get('subagent', scopeKey)
    expect(schema).toBeDefined()
    const properties = (schema?.parameters as { properties?: Record<string, unknown> }).properties ?? {}
    expect(Object.keys(properties).sort()).toEqual(
      ['description', 'model', 'name', 'prompt', 'provider', 'reasoning_effort', 'role'].sort(),
    )
  })

  it('starts a role activation on the chain head and returns the child name', async () => {
    const settings = plainSettings(ROLES)
    const { definition, started, child, failover } = await harness(settings)
    const value = await call(definition, { description: 'tidy docs', prompt: 'tidy the docs', role: 'fast' })
    expect(value).toEqual({ kind: 'activation', name: 'agent-1' })
    expect(started).toHaveLength(1)
    expect(started[0]?.providerName).toBe('spawn')
    expect(started[0]?.agentOptions).toEqual({ provider: 'a', model: 'cheap' })
    expect(started[0]?.label).toBe('tidy docs')
    expect(started[0]?.prompt).toEqual([{ type: 'text', text: 'tidy the docs' }])
    expect(started[0]?.delivery).toBe('parent')
    expect(started[0]?.maxDepth).toBe(1)
    // The child is tracked for priority failover diagnostics.
    expect(failover.tracks(child)).toBe(true)
  })

  it('forwards an explicit child name and direct route reasoning effort', async () => {
    const settings = plainSettings(ROLES)
    const { definition, started } = await harness(settings)
    const value = await call(definition, {
      description: 'x',
      prompt: 'do it',
      name: 'helper-1',
      provider: 'a',
      model: 'fallback',
      reasoning_effort: 'high',
    })
    expect(value).toEqual({ kind: 'activation', name: 'helper-1' })
    expect(started[0]?.name).toBe('helper-1')
    expect(started[0]?.agentOptions).toMatchObject({
      provider: 'a',
      model: 'fallback',
      reasoningEffort: 'high',
    })
  })

  it('walks the configured fallback role for a direct route', async () => {
    const settings = plainSettings({
      ...ROLES,
      routing: { fallback: true, fallbackRole: 'fast', aiEnabled: false, aiTimeoutMs: 8000 },
    })
    const { definition, started, child, failover } = await harness(settings)
    await call(definition, { description: 'x', prompt: 'do it', provider: 'a', model: 'cheap' })
    expect(started[0]?.agentOptions).toEqual({ provider: 'a', model: 'cheap' })
    expect(failover.tracks(child)).toBe(true)
  })

  it('inherits the parent route when the model names nothing', async () => {
    const settings = plainSettings({ pool: ROLES.pool })
    const { definition, started } = await harness(settings)
    await call(definition, { description: 'x', prompt: 'do it' })
    expect(started[0]?.agentOptions).toBeUndefined()
  })

  it('refuses a route outside the pool and an unknown role', async () => {
    const settings = plainSettings(ROLES)
    const { definition } = await harness(settings)
    await expect(call(definition, { description: 'x', prompt: 'p', provider: 'z', model: 'nope' }))
      .rejects.toThrow(/not in the operator's model pool/)
    await expect(call(definition, { description: 'x', prompt: 'p', role: 'ghost' }))
      .rejects.toThrow(/unknown role "ghost"/)
  })

  it('refuses reasoning_effort without a direct route', async () => {
    const settings = plainSettings(ROLES)
    const { definition } = await harness(settings)
    await expect(call(definition, { description: 'x', prompt: 'p', role: 'fast', reasoning_effort: 'high' }))
      .rejects.toThrow(/`reasoning_effort` requires `provider` and `model`/)
  })

  it('refuses a delegation when the configured provider is not registered', async () => {
    const settings = plainSettings({ ...ROLES, delegate: { provider: 'missing', toolName: 'subagent' } })
    const { definition } = await harness(settings)
    await expect(call(definition, { description: 'x', prompt: 'p', role: 'fast' }))
      .rejects.toThrow(/subagent provider "missing" is not registered/)
  })
})
