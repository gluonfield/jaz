import { describe, expect, test } from 'bun:test'
import { filterModelSuggestions, modelSuggestionLabel } from './modelSuggestion'
import { modelReasoningSelection } from './reasoningEfforts'

const input = {
  settings: undefined,
  agent: 'codex',
  model: 'gpt-test',
  requested: 'high',
  inherited: '',
  settingsMode: false,
}

describe('modelReasoningSelection', () => {
  test.each(['pending', 'error'])('preserves effort while the catalog is %s', (status) => {
    const selection = modelReasoningSelection({ ...input, catalog: { status } })

    expect(selection).toEqual({
      options: [],
      effectiveEffort: 'high',
      supported: true,
      status,
      blocked: true,
    })
  })

  test('holds a start on the agent’s saved effort until the model’s levels are known', () => {
    const selection = modelReasoningSelection({ ...input, requested: '', inherited: 'xhigh', catalog: { status: 'pending' } })

    expect(selection.effectiveEffort).toBe('xhigh')
    expect(selection.blocked).toBeTrue()
  })

  test('suppresses the inherited effort after an explicit unavailable capability', () => {
    const selection = modelReasoningSelection({
      ...input,
      catalog: {
        status: 'ready',
        unknownModel: 'unavailable',
        suggestions: [{ value: 'gpt-test', label: 'Test', reasoning: { status: 'unavailable' } }],
      },
    })

    expect(selection.effectiveEffort).toBe('none')
    expect(selection.supported).toBeFalse()
    expect(selection.status).toBe('ready')
    expect(selection.blocked).toBeFalse()
  })

  test('uses advertised model efforts when capabilities are ready', () => {
    const catalog = {
      status: 'ready',
      unknownModel: 'unavailable',
      suggestions: [{
        value: 'gpt-test',
        label: 'Test',
        reasoning: { status: 'ready', efforts: ['low', 'high'] },
      }],
    }

    expect(modelReasoningSelection({ ...input, catalog }).supported).toBeTrue()
    expect(modelReasoningSelection({ ...input, requested: 'minimal', catalog }).supported).toBeFalse()
  })

  test('lets a thinking model without effort controls use its automatic default', () => {
    const catalog = {
      status: 'ready',
      unknownModel: 'unavailable',
      suggestions: [{ value: 'gpt-test', label: 'Test', reasoning: { status: 'ready', automatic: true } }],
    }
    const selection = modelReasoningSelection({
      ...input,
      catalog,
    })

    expect(selection.options).toEqual([])
    expect(selection.effectiveEffort).toBe('none')
    expect(selection.supported).toBeFalse()
    expect(selection.blocked).toBeFalse()

    expect(modelReasoningSelection({ ...input, requested: 'none', catalog }).supported).toBeTrue()
  })

  test('uses server-provided aliases across providers', () => {
    const suggestions = [{
      value: 'openai/gpt-test',
      label: 'Test',
      aliases: ['gpt-test'],
      reasoning: { status: 'ready', efforts: ['high'] },
    }]
    const selection = modelReasoningSelection({
      ...input,
      catalog: {
        status: 'ready',
        unknownModel: 'unavailable',
        suggestions,
      },
    })

    expect(selection.supported).toBeTrue()
    expect(selection.effectiveEffort).toBe('high')
    expect(modelSuggestionLabel(suggestions, 'gpt-test')).toBe('Test')
    expect(filterModelSuggestions(suggestions, 'gpt-test')).toEqual(suggestions)
  })

  test('runs a saved per-level model id at the level it names until another is picked', () => {
    const catalog = {
      status: 'ready',
      unknownModel: 'ready',
      suggestions: [{
        value: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        aliases: ['gemini-4-neon-high', 'gemini-4-neon-xhigh'],
        reasoning: { status: 'ready', efforts: ['high', 'xhigh'] },
      }],
    }
    const saved = { ...input, agent: 'antigravity', model: 'gemini-4-neon-high', catalog }

    expect(modelReasoningSelection({ ...saved, requested: '' }).effectiveEffort).toBe('high')
    expect(modelReasoningSelection({ ...saved, requested: 'xhigh' }).effectiveEffort).toBe('xhigh')
    expect(modelReasoningSelection({ ...saved, model: 'gemini-4-neon', requested: '' }).effectiveEffort).toBe('')
  })

  test('preserves effort when a ready catalog still marks the model pending', () => {
    const selection = modelReasoningSelection({
      ...input,
      catalog: {
        status: 'ready',
        unknownModel: 'unavailable',
        suggestions: [{ value: 'gpt-test', label: 'Test', reasoning: { status: 'pending' } }],
      },
    })

    expect(selection.effectiveEffort).toBe('high')
    expect(selection.supported).toBeTrue()
    expect(selection.status).toBe('pending')
    expect(selection.blocked).toBeTrue()
  })
})

describe('the effort a thread starts at', () => {
  const effortFor = (requested, inherited, reasoning) => modelReasoningSelection({
    ...input,
    requested,
    inherited,
    catalog: {
      status: 'ready',
      unknownModel: 'unavailable',
      suggestions: [{ value: 'gpt-test', label: 'Test', reasoning: { status: 'ready', ...reasoning } }],
    },
  }).effectiveEffort
  const levels = { efforts: ['low', 'medium', 'high'] }

  test('falls back to the agent’s saved effort, then the model’s default', () => {
    expect(effortFor('high', 'medium', levels)).toBe('high')
    expect(effortFor('xhigh', 'medium', levels)).toBe('medium')
    expect(effortFor('', 'medium', levels)).toBe('medium')
    expect(effortFor('xhigh', 'max', { ...levels, default_effort: 'low' })).toBe('low')
  })

  test('clears an effort the model lacks when no other level is known', () => {
    expect(effortFor('xhigh', '', levels)).toBe('none')
    expect(effortFor('', 'xhigh', levels)).toBe('none')
    expect(effortFor('', 'xhigh', { automatic: true })).toBe('none')
  })

  test('leaves the provider its default when nothing was chosen', () => {
    expect(effortFor('', '', { ...levels, default_effort: 'low' })).toBe('')
  })

  test('keeps an explicit clear over the agent’s saved effort', () => {
    expect(effortFor('none', 'medium', levels)).toBe('none')
  })
})
