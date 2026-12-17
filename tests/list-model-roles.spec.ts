import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { LIST_ROLES_TOOL_NAME, registerListRolesTool } from '../src/tools/list-model-roles.ts'
import { inspectRoleConfig } from '../src/settings.ts'
import type { RoleConfigProblem, RoleConfigSettings } from '../src/settings.ts'
import { plainSettings } from './fixtures.ts'

const SIGNAL = new AbortController().signal
let counter = 0

/** Mount the real tool runtime, register the listing tool, and execute it. */
async function call(
  settings: RoleConfigSettings,
  problems: readonly RoleConfigProblem[] = [],
): Promise<{ raw: unknown; text: string }> {
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  registerListRolesTool(ctx, { settings: () => settings, problems: () => problems })
  const definition = ctx.tools.get(LIST_ROLES_TOOL_NAME)
  if (definition === undefined) throw new Error('list_model_roles did not register')
  const args = {}
  const raw = await definition.execute(args, {
    signal: SIGNAL,
    callId: ToolCallId(`call-${++counter}`),
    name: LIST_ROLES_TOOL_NAME,
    arguments: args,
  } as unknown as ToolRunContext)
  const content = definition.output.render(args, raw as JsonValue)
  return {
    raw,
    text: content.filter(block => block.type === 'text').map(block => block.text).join(''),
  }
}

const SETTINGS = plainSettings({
  pool: [{ provider: 'a', model: 'm', description: 'does small edits' }],
  roles: [
    {
          id: 'fast',
          label: 'Fast',
          description: 'quick scoped work',
          chain: [{ provider: 'a', model: 'm' }],
        },
  ],
})

describe('list_model_roles', () => {
  it('registers a parameterless tool whose schema carries the name', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    registerListRolesTool(ctx, { settings: () => SETTINGS, problems: () => [] })
    const schema = ctx.tools.get(LIST_ROLES_TOOL_NAME)
    expect(schema).toBeDefined()
    expect(Object.keys((schema?.parameters as { properties?: object }).properties ?? {})).toEqual([])
  })

  it('returns roles and pool models, and never a role member', async () => {
    const { raw, text } = await call(SETTINGS)
    expect(raw).toEqual({
      roles: [
        { id: 'fast', label: 'Fast', description: 'quick scoped work' },
      ],
      models: [{ provider: 'a', model: 'm', label: 'm', description: 'does small edits' }],
      problems: [],
    })
    expect(text).toContain('- fast Fast: quick scoped work')
    expect(text).toContain('- a/m: does small edits')
  })

  it('passes configuration problems through to the model', async () => {
    const problems = inspectRoleConfig(plainSettings({ delegate: { provider: ' ', toolName: 'subagent' } }))
    const { raw, text } = await call(SETTINGS, problems)
    expect((raw as { problems: string[] }).problems)
      .toEqual(['delegate.provider: the delegation tool needs a subagent provider name'])
    expect(text).toContain('Configuration problems the operator should fix:')
  })

  it('reports an unconfigured deployment instead of an empty list', async () => {
    const { text } = await call(plainSettings())
    expect(text).toBe('No role presets and no model pool are configured on this deployment yet.')
  })
})
