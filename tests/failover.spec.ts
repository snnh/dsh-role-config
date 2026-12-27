import { format } from 'node:util'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { LlmAttemptId, type LlmFailure, type UserMessage } from '@deepseek-ai/dsh-llm'
import { FailoverRegistry, installFailover, isFallbackFailure } from '../src/failover.ts'
import type { PendingRetry } from '../src/failover.ts'
import type { RouteMember } from '../src/settings.ts'

const CHAIN: readonly RouteMember[] = [
  { provider: 'a', model: 'one' },
  { provider: 'a', model: 'two' },
  { provider: 'a', model: 'three' },
]

/** A stand-in agent: the registry only keys a WeakMap by identity. */
function agent(id = 'agent'): Agent {
  return { id } as unknown as Agent
}

/** The failure shape the registry inspects. */
function failure(code = 'RATE_LIMIT', status?: number): LlmFailure {
  return { code, message: code, ...status === undefined ? {} : { status } } as LlmFailure
}

/** A human message the pre-step hook would claim. */
function userMessage(): UserMessage {
  return { source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] } as unknown as UserMessage
}

/** One of this plugin's automatic continuation messages. */
function fallbackMessage(): UserMessage {
  return {
    source: { kind: 'retry', roleConfigFallback: true, from: 'a/one', to: 'a/two' },
    content: [],
  } as unknown as UserMessage
}

function build(options: { enabled?: boolean; top?: boolean; fallbackRole?: () => { role: string; chain: readonly RouteMember[] } | undefined } = {}): {
  registry: FailoverRegistry
  warnings: string[]
  fallbackRole: { role: string; chain: readonly RouteMember[] }
} {
  const warnings: string[] = []
  const fallbackRole = { role: 'fallback', chain: CHAIN }
  const registry = new FailoverRegistry(
    { warn: (message, ...args) => { warnings.push(format(message, ...args)) } },
    {
      enabled: () => options.enabled ?? true,
      isTopLevel: () => options.top ?? true,
      fallbackRole: options.fallbackRole ?? (() => fallbackRole),
    },
  )
  return { registry, warnings, fallbackRole }
}

describe('role-config public-seam failover', () => {
  it('classifies recoverable failures and excludes auth, quota, and invalid requests', () => {
    for (const code of ['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED']) {
      expect(isFallbackFailure(failure(code)), code).toBe(true)
    }
    expect(isFallbackFailure(failure('CUSTOM', 429))).toBe(true)
    expect(isFallbackFailure(failure('CUSTOM', 408))).toBe(true)
    expect(isFallbackFailure(failure('CUSTOM', 503))).toBe(true)
    for (const code of ['AUTH', 'QUOTA', 'ACCOUNT_QUOTA', 'INVALID_REQUEST', 'CONTEXT_WINDOW_EXCEEDED', 'IMAGE_OFFLOAD_REQUIRED']) {
      expect(isFallbackFailure(failure(code)), code).toBe(false)
    }
    expect(isFallbackFailure(failure('CUSTOM', 400))).toBe(false)
  })

  it('prepares the next entry of the fallback role and tries each candidate once', () => {
    const { registry, warnings } = build()
    const subject = agent()
    const first = registry.registerFailure(subject, CHAIN[0] as RouteMember, failure('RATE_LIMIT'))
    expect(first).toMatchObject({ role: 'fallback', from: CHAIN[0], to: CHAIN[1] })
    expect(registry.takePending(subject)).toEqual(first)
    expect(registry.takePending(subject)).toBeUndefined()
    const second = registry.registerFailure(subject, CHAIN[1] as RouteMember, failure('SERVER'))
    expect(second).toMatchObject({ from: CHAIN[1], to: CHAIN[2] })
    registry.takePending(subject)
    expect(registry.registerFailure(subject, CHAIN[2] as RouteMember, failure('TIMEOUT'))).toBeUndefined()
    expect(warnings.join('\n')).toContain('exhausted its fallback chain at a/three; the failure stands')
  })

  it('does not fall back on non-recoverable failures or while fallback is off', () => {
    const { registry } = build()
    expect(registry.registerFailure(agent(), CHAIN[0] as RouteMember, failure('AUTH'))).toBeUndefined()
    expect(registry.registerFailure(agent(), CHAIN[0] as RouteMember, failure('QUOTA'))).toBeUndefined()
    const disabled = build({ enabled: false })
    expect(disabled.registry.registerFailure(agent(), CHAIN[0] as RouteMember, failure('RATE_LIMIT'))).toBeUndefined()
  })

  it('resets candidates for a new human or manual-retry round, not for its own continuation', () => {
    const { registry } = build()
    const subject = agent()
    registry.registerFailure(subject, CHAIN[0] as RouteMember, failure('RATE_LIMIT'))
    registry.takePending(subject)
    registry.noteStep(subject, [fallbackMessage()])
    // Still the same round: the next failure advances to the third candidate.
    expect(registry.registerFailure(subject, CHAIN[1] as RouteMember, failure('SERVER'))).toMatchObject({ to: CHAIN[2] })
    registry.takePending(subject)
    // A real user message starts a new round: the first fallback candidate is eligible again.
    registry.noteStep(subject, [userMessage()])
    expect(registry.registerFailure(subject, CHAIN[0] as RouteMember, failure('RATE_LIMIT'))).toMatchObject({ to: CHAIN[1] })
  })

  it('tracks delegated children for diagnostics but does not prepare a child continuation', () => {
    const { registry, warnings } = build({ top: false })
    const child = agent('child')
    registry.track(child, 'fast', CHAIN)
    expect(registry.tracks(child)).toBe(true)
    expect(registry.registerFailure(child, CHAIN[0] as RouteMember, failure('RATE_LIMIT'))).toBeUndefined()
    expect(registry.takePending(child)).toBeUndefined()
    expect(warnings.join('\n')).toContain('a delegated child cannot switch models inside one failed step')
    expect(registry.autoRetryEligible(child)).toBe(false)
    registry.forget(child)
    expect(registry.tracks(child)).toBe(false)
  })

  it('ignores chains with nowhere to fall and classification edges', () => {
    const { registry } = build()
    const single = agent('single')
    registry.track(single, 'fast', [CHAIN[0] as RouteMember])
    expect(registry.tracks(single)).toBe(false)
    expect(registry.takePending(single)).toBeUndefined()
    const noRole = build({ fallbackRole: () => undefined }).registry
    expect(noRole.registerFailure(agent(), CHAIN[0] as RouteMember, failure('RATE_LIMIT'))).toBeUndefined()
  })

  it('keeps the pending type usable by callers', () => {
    const pending: PendingRetry = {
      role: 'fallback',
      from: CHAIN[0] as RouteMember,
      to: CHAIN[1] as RouteMember,
      failureCode: 'RATE_LIMIT',
    }
    expect(pending.role).toBe('fallback')
  })
})

/** A fake top-level agent with one failed turn ending in the session log. */
function topLevelAgent(over: {
  current?: { provider: string; model: string }
  nextTurn?: UserMessage[]
  endCode?: string
} = {}): {
  agent: Agent
  selected: unknown[]
  followups: UserMessage[]
} {
  const selected: unknown[] = []
  const followups: UserMessage[] = []
  let current = over.current ?? { provider: 'a', model: 'one' }
  const events = [{
    type: 'turn/end',
    seq: 10,
    time: 0,
    data: { reason: { kind: 'error', error: failure(over.endCode ?? 'RATE_LIMIT') } },
  }]
  const inbox = { nextTurn: over.nextTurn ?? [], nextStep: [] }
  const agent = {
    id: 'top-1',
    status: 'idle',
    model: {
      current: () => current,
      select: (selection: { provider: string; model: string }) => {
        selected.push(selection)
        current = selection
      },
    },
    session: {
      requestHeader: () => ({ config: { provider: 'a', model: 'one' } }),
      snapshotEvents: () => events,
    },
    inbox,
    followup: (message: UserMessage) => { followups.push(message) },
  } as unknown as Agent
  return { agent, selected, followups }
}

/** Trigger the request-finish waterfall for one agent's failed attempt. */
async function requestError(ctx: Context, agent: Agent, code = 'RATE_LIMIT', downstream = async () => undefined as { kind: 'retry' } | undefined): Promise<unknown> {
  const now = Date.now()
  return ctx.waterfall(
    'agent/request-finish',
    {
      agent,
      turn: 1,
      step: 1,
      attemptId: LlmAttemptId('attempt-1'),
      config: { provider: 'a', model: 'one' } as never,
      reason: { kind: 'error', failure: failure(code) },
      retryPolicy: undefined,
      signal: new AbortController().signal,
      startTime: now,
      endTime: now,
    },
    downstream,
  )
}

describe('installing the public-seam failover listeners', () => {
  it('selects the next route and queues an empty retry continuation on idle', async () => {
    const ctx = new Context()
    const warnings: string[] = []
    const registry = new FailoverRegistry({ warn: (message, ...args) => { warnings.push(format(message, ...args)) } }, {
      enabled: () => true,
      isTopLevel: () => true,
      fallbackRole: () => ({ role: 'fallback', chain: CHAIN }),
    })
    installFailover(ctx, registry)
    const { agent, selected, followups } = topLevelAgent()
    expect(await requestError(ctx, agent)).toBeUndefined()
    expect(selected).toEqual([])
    ctx.emit('agent/status', { agent, status: 'idle' })
    await Promise.resolve()
    expect(selected).toEqual([{ provider: 'a', model: 'two' }])
    expect(followups).toHaveLength(1)
    expect(followups[0]?.content).toEqual([])
    expect(followups[0]?.source).toMatchObject({ kind: 'retry', roleConfigFallback: true })
    expect(warnings.join('\n')).toContain('retrying on a/two in a continuation turn')
  })

  it('leaves a failure to a downstream retry listener and never falls back on auth errors', async () => {
    const ctx = new Context()
    const registry = new FailoverRegistry({ warn: () => undefined }, {
      enabled: () => true,
      isTopLevel: () => true,
      fallbackRole: () => ({ role: 'fallback', chain: CHAIN }),
    })
    installFailover(ctx, registry)
    const first = topLevelAgent()
    expect(await requestError(ctx, first.agent, 'RATE_LIMIT', async () => ({ kind: 'retry' }))).toEqual({ kind: 'retry' })
    ctx.emit('agent/status', { agent: first.agent, status: 'idle' })
    await Promise.resolve()
    expect(first.selected).toEqual([])
    expect(first.followups).toEqual([])

    const second = topLevelAgent()
    expect(await requestError(ctx, second.agent, 'AUTH')).toBeUndefined()
    ctx.emit('agent/status', { agent: second.agent, status: 'idle' })
    await Promise.resolve()
    expect(second.selected).toEqual([])
    expect(second.followups).toEqual([])
  })

  it('does not override queued input or a concurrent user model switch', async () => {
    const ctx = new Context()
    const registry = new FailoverRegistry({ warn: () => undefined }, {
      enabled: () => true,
      isTopLevel: () => true,
      fallbackRole: () => ({ role: 'fallback', chain: CHAIN }),
    })
    installFailover(ctx, registry)
    const queued = topLevelAgent({ nextTurn: [userMessage()] })
    await requestError(ctx, queued.agent)
    ctx.emit('agent/status', { agent: queued.agent, status: 'idle' })
    await Promise.resolve()
    expect(queued.selected).toEqual([])
    expect(queued.followups).toEqual([])

    const switched = topLevelAgent({ current: { provider: 'a', model: 'three' } })
    await requestError(ctx, switched.agent)
    ctx.emit('agent/status', { agent: switched.agent, status: 'idle' })
    await Promise.resolve()
    expect(switched.selected).toEqual([])
    expect(switched.followups).toEqual([])
  })
})
