import { describe, expect, it } from 'vitest'
import { CapabilityDirectory } from '../src/capabilities.ts'
import { createModelRoleService } from '../src/role-service.ts'
import type { RoleConfigSettings } from '../src/settings.ts'
import { plainSettings } from './fixtures.ts'

/** A model directory that serves only the named routes. */
function directory(served: readonly string[]): CapabilityDirectory {
  const llm = {
    listProviders: () => [{ id: 'a', name: 'A' }],
    resolveModelInfo: (provider: string, model: string) => served.includes(`${provider}/${model}`)
      ? Promise.resolve({ provider, id: model, name: model })
      : Promise.reject(new Error('unavailable')),
  }
  return new CapabilityDirectory(llm as never)
}

describe('model role service', () => {
  it('resolves the unified fast role from bindings.fast, preferring a served member', async () => {
    const settings = plainSettings({
      pool: [
        { provider: 'a', model: 'gone', description: 'old', reasoningEffort: 'low' },
        { provider: 'a', model: 'live', description: 'new', reasoningEffort: 'high' },
      ],
      roles: [
        { id: 'fast', label: 'Fast', chain: [{ provider: 'a', model: 'gone' }, { provider: 'a', model: 'live' }] },
      ],
      bindings: {
        compact: { kind: 'off' },
        sessionTitle: { kind: 'off' },
        delegateDefault: { kind: 'off' },
        fast: { kind: 'role', role: 'fast' },
        timeline: { kind: 'off' },
        autoReview: { kind: 'off' },
      },
    })
    const service = createModelRoleService({ settings: () => settings, capabilities: directory(['a/live']) })
    await expect(service.resolveFast()).resolves.toEqual({
      role: 'fast',
      provider: 'a',
      model: 'live',
      reasoningEffort: 'high',
    })
  })

  it('falls back to a role literally named fast when bindings.fast is off', async () => {
    const settings = plainSettings({
      pool: [{ provider: 'a', model: 'm', description: 'model' }],
      roles: [{ id: 'fast', label: 'Fast', chain: [{ provider: 'a', model: 'm' }] }],
    })
    const service = createModelRoleService({ settings: () => settings, capabilities: directory(['a/m']) })
    await expect(service.resolveFast()).resolves.toEqual({ role: 'fast', provider: 'a', model: 'm' })
  })

  it('resolves an explicit role and reports missing or empty roles', async () => {
    const settings: RoleConfigSettings = plainSettings({
      pool: [{ provider: 'a', model: 'm', description: 'model' }],
      roles: [
        { id: 'premium', label: 'Premium', chain: [{ provider: 'a', model: 'm' }] },
        { id: 'empty', label: 'Empty', chain: [] },
      ],
    })
    const service = createModelRoleService({ settings: () => settings, capabilities: directory(['a/m']) })
    await expect(service.resolveRole('premium')).resolves.toEqual({ role: 'premium', provider: 'a', model: 'm' })
    await expect(service.resolveRole('empty')).resolves.toBeUndefined()
    await expect(service.resolveRole('ghost')).resolves.toBeUndefined()
  })

  it('reports no fast role when none is configured', async () => {
    const service = createModelRoleService({
      settings: () => plainSettings(),
      capabilities: directory([]),
    })
    await expect(service.resolveFast()).resolves.toBeUndefined()
  })
})
