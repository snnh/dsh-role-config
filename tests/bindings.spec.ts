import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { CapabilityDirectory } from '../src/capabilities.ts'
import { applyBindings, findBindableRows, resolveBindingRoute } from '../src/bindings.ts'
import type { RoleConfigSettings } from '../src/settings.ts'
import { plainSettings } from './fixtures.ts'

const SIGNAL = new AbortController().signal

/** Two pool models, only the second of which an adapter actually serves. */
const POOL = [
  { provider: 'a', model: 'gone', description: 'retired' },
  { provider: 'a', model: 'live', description: 'serving' },
]

const ROLES = {
  pool: POOL,
  roles: [
    { id: 'cheap', label: 'Cheap', chain: [{ provider: 'a', model: 'gone' }, { provider: 'a', model: 'live' }] },
  ],
  bindings: {
    compact: { kind: 'role' as const, role: 'cheap' },
    sessionTitle: { kind: 'off' as const },
    delegateDefault: { kind: 'off' as const },
    fast: { kind: 'off' as const },
    timeline: { kind: 'off' as const },
    autoReview: { kind: 'off' as const },
  },
}

/** A loader entry named by the compaction module. */
function compactionEntry(): unknown {
  return {
    options: { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic', config: {} },
    fiber: {},
  }
}

describe('role-config function bindings', () => {
  it('prefers a member the adapter still serves', async () => {
    const llm = {
      listProviders: () => [{ id: 'a', name: 'A' }],
      resolveModelInfo: (provider: string, model: string) => model === 'live'
        ? Promise.resolve({ provider, id: model, name: model })
        : Promise.reject(new Error('no such model')),
    }
    const directory = new CapabilityDirectory(llm as never)
    const settings = plainSettings(ROLES)
    await directory.prepare(settings, SIGNAL)
    expect(resolveBindingRoute(settings, directory, settings.bindings.compact)).toEqual({ provider: 'a', model: 'live' })
    expect(resolveBindingRoute(settings, directory, { kind: 'off' })).toBeUndefined()
  })

  it('writes the resolved route into the feature row and clears it when unbound', async () => {
    const ctx = new Context()
    const writes: Record<string, unknown>[] = []
    const entry = compactionEntry() as { options: { config: Record<string, unknown> } }
    let state: Record<string, unknown> = {}
    ctx.provide('loader', { entries: () => [entry] } as never)
    ctx.provide('configEditor', {
      edit: (_entry: never, change: (current: Record<string, unknown>) => Record<string, unknown>) => {
        state = change(state)
        entry.options.config = state
        writes.push(state)
        return Promise.resolve()
      },
    } as never)
    const directory = new CapabilityDirectory(undefined)
    const settings = plainSettings(ROLES)
    await applyBindings({ ctx, settings, capabilities: directory, warn: () => undefined })
    expect(writes.at(-1)).toEqual({ summarizationProvider: 'a', summarizationModel: 'gone' })

    // Turning the binding off clears the pair, restoring the feature default.
    await applyBindings({
      ctx,
      settings: plainSettings({ ...ROLES, bindings: { ...ROLES.bindings, compact: { kind: 'off' }, fast: { kind: 'off' } } }),
      capabilities: directory,
      warn: () => undefined,
    })
    expect(writes.at(-1)).toEqual({})
  })

  it('reports the rows it can bind', () => {
    const ctx = new Context()
    ctx.provide('loader', { entries: () => [compactionEntry(), { options: { id: 'x', name: 'other' } }] } as never)
    const rows = findBindableRows(ctx, {
      key: 'compact',
      modules: ['@deepseek-ai/dsh-compaction-basic'],
      fields: ['summarizationProvider', 'summarizationModel'],
      label: 'context compaction',
    })
    expect(rows.map(row => row.id)).toEqual(['compaction-basic'])
  })

  it('leaves a row the editor will not accept on the feature default', async () => {
    const ctx = new Context()
    const edits: unknown[] = []
    const warnings: string[] = []
    // A row a group mounts is live but outside the editor's profile rows; the
    // editor rejects it, so the binding must not offer it.
    ctx.provide('loader', { entries: () => [compactionEntry()] } as never)
    ctx.provide('configEditor', {
      entries: () => [],
      edit: () => {
        edits.push('edit')
        return Promise.resolve()
      },
    } as never)
    await applyBindings({
      ctx,
      settings: plainSettings(ROLES) as RoleConfigSettings,
      capabilities: new CapabilityDirectory(undefined),
      warn: message => { warnings.push(message) },
    })
    expect(edits).toEqual([])
    expect(warnings).toContain('no editable row carries %s; the binding stays dormant')
  })

  it('keeps quiet when nothing is bound', async () => {
    const ctx = new Context()
    const warnings: string[] = []
    await applyBindings({
      ctx,
      settings: plainSettings() as RoleConfigSettings,
      capabilities: new CapabilityDirectory(undefined),
      warn: message => { warnings.push(message) },
    })
    expect(warnings).toEqual([])
  })

  it('uses the unified fast role when a function binding is off', async () => {
    const ctx = new Context()
    const writes: Record<string, unknown>[] = []
    ctx.provide('loader', { entries: () => [compactionEntry()] } as never)
    ctx.provide('configEditor', {
      edit: (_entry: never, change: (current: Record<string, unknown>) => Record<string, unknown>) => {
        writes.push(change(writes.at(-1) ?? {}))
        return Promise.resolve()
      },
    } as never)
    const settings = plainSettings({
      ...ROLES,
      bindings: {
        compact: { kind: 'off' },
        sessionTitle: { kind: 'off' },
        delegateDefault: { kind: 'off' },
        fast: { kind: 'role', role: 'cheap' },
        timeline: { kind: 'off' },
        autoReview: { kind: 'off' },
      },
    })
    await applyBindings({ ctx, settings, capabilities: new CapabilityDirectory(undefined), warn: () => undefined })
    expect(writes.at(-1)).toEqual({ summarizationProvider: 'a', summarizationModel: 'gone' })
  })

  it('rewrites a compaction row nested inside an editable preset', async () => {
    const ctx = new Context()
    const preset = {
      options: {
        id: 'preset-standard',
        name: '@deepseek-ai/dsh-agent-preset',
        config: {
          id: 'standard',
          plugins: [
            { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { suffix: 'x' } },
            {
              id: 'compaction-basic',
              name: '@deepseek-ai/dsh-compaction-basic',
              config: { maxTokens: 4096, nested: { flag: true } },
            },
          ],
        },
      },
      fiber: {},
    }
    const writes: Array<{ entry: unknown; next: unknown; current: unknown }> = []
    ctx.provide('loader', { entries: () => [preset] } as never)
    ctx.provide('configEditor', {
      entries: () => [preset],
      edit: (entry: never, change: (current: Record<string, unknown>) => Record<string, unknown>) => {
        const current = preset.options.config
        const next = change(current)
        ;(preset.options as { config: unknown }).config = next
        writes.push({ entry, next, current })
        return Promise.resolve()
      },
    } as never)
    const settings = plainSettings(ROLES)
    const rows = findBindableRows(ctx, {
      key: 'compact',
      modules: ['@deepseek-ai/dsh-compaction-basic'],
      fields: ['summarizationProvider', 'summarizationModel'],
      label: 'context compaction',
    })
    expect(rows.map(row => row.id)).toEqual(['preset-standard#compaction-basic'])
    await applyBindings({ ctx, settings, capabilities: new CapabilityDirectory(undefined), warn: () => undefined })
    expect(writes).toHaveLength(1)
    expect(writes[0]?.next).toEqual({
      id: 'standard',
      plugins: [
        { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { suffix: 'x' } },
        {
          id: 'compaction-basic',
          name: '@deepseek-ai/dsh-compaction-basic',
          config: {
            maxTokens: 4096,
            nested: { flag: true },
            summarizationProvider: 'a',
            summarizationModel: 'gone',
          },
        },
      ],
    })
  })

  it('binds auxiliary slot rows including the resolved reasoning effort, then clears them', async () => {
    const ctx = new Context()
    const titleEntry = {
      options: { id: 'auxiliary-model-session-title', name: '@deepseek-ai/dsh-auxiliary-model/slot', config: {} },
      fiber: {},
    }
    const timelineEntry = {
      options: { id: 'auxiliary-model-timeline-report', name: '@deepseek-ai/dsh-auxiliary-model/slot', config: {} },
      fiber: {},
    }
    const autoReviewEntry = {
      options: { id: 'auxiliary-model-auto-review', name: '@deepseek-ai/dsh-auxiliary-model/slot', config: {} },
      fiber: {},
    }
    const configs = new Map<unknown, Record<string, unknown>>([
      [titleEntry, {}],
      [timelineEntry, {}],
      [autoReviewEntry, {}],
    ])
    ctx.provide('loader', { entries: () => [titleEntry, timelineEntry, autoReviewEntry] } as never)
    ctx.provide('configEditor', {
      edit: (entry: never, change: (current: Record<string, unknown>) => Record<string, unknown>) => {
        const next = change(configs.get(entry) ?? {})
        configs.set(entry, next)
        ;(entry as { options: { config: unknown } }).options.config = next
        return Promise.resolve()
      },
    } as never)
    const bindings = {
      compact: { kind: 'off' as const },
      sessionTitle: { kind: 'role' as const, role: 'fast' },
      delegateDefault: { kind: 'off' as const },
      fast: { kind: 'off' as const },
      timeline: { kind: 'role' as const, role: 'fast' },
      autoReview: { kind: 'role' as const, role: 'fast' },
    }
    const settings = plainSettings({
      pool: [{ provider: 'a', model: 'm', description: 'model', reasoningEffort: 'high' }],
      roles: [{ id: 'fast', label: 'Fast', chain: [{ provider: 'a', model: 'm' }] }],
      bindings,
    })
    await applyBindings({ ctx, settings, capabilities: new CapabilityDirectory(undefined), warn: () => undefined })
    const slotConfig = { model: { provider: 'a', model: 'm' }, reasoningEffort: 'high' }
    expect(configs.get(titleEntry)).toEqual(slotConfig)
    expect(configs.get(timelineEntry)).toEqual(slotConfig)
    expect(configs.get(autoReviewEntry)).toEqual(slotConfig)
    await applyBindings({
      ctx,
      settings: plainSettings({
        roles: [],
        bindings: {
          ...bindings,
          sessionTitle: { kind: 'off' },
          timeline: { kind: 'off' },
          autoReview: { kind: 'off' },
        },
      }),
      capabilities: new CapabilityDirectory(undefined),
      warn: () => undefined,
    })
    expect(configs.get(titleEntry)).toEqual({})
    expect(configs.get(timelineEntry)).toEqual({})
    expect(configs.get(autoReviewEntry)).toEqual({})
  })

  it('matches auxiliary preference rows by exact row id', async () => {
    const ctx = new Context()
    const entries = [
      { options: { id: 'auxiliary-model-session-title', name: '@deepseek-ai/dsh-auxiliary-model/slot', config: {} }, fiber: {} },
      { options: { id: 'auxiliary-model-timeline-report', name: '@deepseek-ai/dsh-auxiliary-model/slot', config: {} }, fiber: {} },
      { options: { id: 'auxiliary-model-auto-review', name: '@deepseek-ai/dsh-auxiliary-model/slot', config: {} }, fiber: {} },
    ]
    const configs = new Map<unknown, Record<string, unknown>>(entries.map(entry => [entry, {}]))
    ctx.provide('loader', { entries: () => entries } as never)
    ctx.provide('configEditor', {
      edit: (entry: never, change: (current: Record<string, unknown>) => Record<string, unknown>) => {
        const next = change(configs.get(entry) ?? {})
        configs.set(entry, next)
        ;(entry as { options: { config: unknown } }).options.config = next
        return Promise.resolve()
      },
    } as never)
    const settings = plainSettings({
      pool: [{ provider: 'a', model: 'm', description: 'model', reasoningEffort: 'high' }],
      roles: [{ id: 'cheap', label: 'Cheap', chain: [{ provider: 'a', model: 'm' }] }],
      bindings: {
        compact: { kind: 'off' },
        sessionTitle: { kind: 'role', role: 'cheap' },
        delegateDefault: { kind: 'off' },
        fast: { kind: 'off' },
        timeline: { kind: 'off' },
        autoReview: { kind: 'off' },
      },
    })
    await applyBindings({ ctx, settings, capabilities: new CapabilityDirectory(undefined), warn: () => undefined })
    expect(configs.get(entries[0])).toEqual({ model: { provider: 'a', model: 'm' }, reasoningEffort: 'high' })
    expect(configs.get(entries[1])).toEqual({})
    expect(configs.get(entries[2])).toEqual({})
  })

  it('does not ask the editor to rewrite a row whose binding fields already match', async () => {
    const ctx = new Context()
    let edits = 0
    const timelineEntry = {
      options: {
        id: 'auxiliary-model-timeline-report',
        name: '@deepseek-ai/dsh-auxiliary-model/slot',
        config: { model: { provider: 'a', model: 'm' }, reasoningEffort: 'high' },
      },
      fiber: {},
    }
    ctx.provide('loader', { entries: () => [timelineEntry] } as never)
    ctx.provide('configEditor', {
      edit: () => {
        edits += 1
        return Promise.resolve()
      },
    } as never)
    const settings = plainSettings({
      pool: [{ provider: 'a', model: 'm', description: 'model', reasoningEffort: 'high' }],
      roles: [{ id: 'fast', label: 'Fast', chain: [{ provider: 'a', model: 'm' }] }],
      bindings: {
        compact: { kind: 'off' },
        sessionTitle: { kind: 'off' },
        delegateDefault: { kind: 'off' },
        fast: { kind: 'off' },
        timeline: { kind: 'role', role: 'fast' },
        autoReview: { kind: 'off' },
      },
    })
    await applyBindings({ ctx, settings, capabilities: new CapabilityDirectory(undefined), warn: () => undefined })
    expect(edits).toBe(0)
  })

  it('preserves operator auxiliary model strings and independent effort when unbound or unset', async () => {
    const ctx = new Context()
    const timelineEntry = {
      options: {
        id: 'auxiliary-model-timeline-report',
        name: '@deepseek-ai/dsh-auxiliary-model/slot',
        config: { model: 'primary', reasoningEffort: 'high' },
      },
      fiber: {},
    }
    ctx.provide('loader', { entries: () => [timelineEntry] } as never)
    ctx.provide('configEditor', {
      edit: (entry: never, change: (current: Record<string, unknown>) => Record<string, unknown>) => {
        const next = change((entry as { options: { config: Record<string, unknown> } }).options.config)
        ;(entry as { options: { config: unknown } }).options.config = next
        return Promise.resolve()
      },
    } as never)
    await applyBindings({
      ctx,
      settings: plainSettings({}),
      capabilities: new CapabilityDirectory(undefined),
      warn: () => undefined,
    })
    expect(timelineEntry.options.config).toEqual({ model: 'primary', reasoningEffort: 'high' })

    const bindings = {
      compact: { kind: 'off' as const },
      sessionTitle: { kind: 'off' as const },
      delegateDefault: { kind: 'off' as const },
      fast: { kind: 'off' as const },
      timeline: { kind: 'role' as const, role: 'cheap' },
      autoReview: { kind: 'off' as const },
    }
    await applyBindings({
      ctx,
      settings: plainSettings({
        pool: [{ provider: 'a', model: 'm', description: 'model' }],
        roles: [{ id: 'cheap', label: 'Cheap', chain: [{ provider: 'a', model: 'm' }] }],
        bindings,
      }),
      capabilities: new CapabilityDirectory(undefined),
      warn: () => undefined,
    })
    expect(timelineEntry.options.config).toEqual({
      model: { provider: 'a', model: 'm' },
      reasoningEffort: 'high',
    })
  })

  it('leaves a feature row inside a literally disabled group alone', async () => {
    const ctx = new Context()
    let edits = 0
    const preset = {
      options: {
        id: 'preset-standard',
        name: '@deepseek-ai/dsh-agent-preset',
        config: {
          id: 'standard',
          plugins: [
            {
              id: 'compaction',
              name: 'cordis:group',
              disabled: true,
              config: [
                { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic', config: {} },
              ],
            },
          ],
        },
      },
      fiber: {},
    }
    ctx.provide('loader', { entries: () => [preset] } as never)
    ctx.provide('configEditor', {
      entries: () => [preset],
      edit: () => {
        edits += 1
        return Promise.resolve()
      },
    } as never)
    const settings = plainSettings(ROLES)
    const rows = findBindableRows(ctx, {
      key: 'compact',
      modules: ['@deepseek-ai/dsh-compaction-basic'],
      fields: ['summarizationProvider', 'summarizationModel'],
      label: 'context compaction',
    })
    expect(rows).toEqual([])
    await applyBindings({ ctx, settings, capabilities: new CapabilityDirectory(undefined), warn: () => undefined })
    expect(edits).toBe(0)
  })
})
