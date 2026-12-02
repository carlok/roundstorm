/**
 * Antigravity CLI adapter.
 *
 * `agy` is a multiplexer, not a brain: `agy models` lists several models behind
 * one binary (which ones changes; see AGY_KNOWN_MODELS). The registry enumerates it so each
 * model registers as its own brain (plan §4.2) — Gemini-via-agy and
 * Claude-via-agy are different brains from Claude-via-claude, because the
 * harness around the model differs even when the weights do not.
 *
 * Quirk: agy appends its own `toolAction`/`toolSummary` keys to schema-shaped
 * output, so the turn schema must not carry `additionalProperties: false`.
 */
import type { AdapterEvent, BrainAdapter, TurnRequest } from './types.ts'
import { capture, clean, streamProcess, which, type StreamOpts } from './spawn.ts'
import type { Tier } from '../types.ts'

/**
 * Model ids confirmed with a signed-in `agy models` and a real call through this
 * adapter (December 2026; the 3.x ids the examples used are now refused). The
 * picker falls back to these when `agy models` lists nothing, and the shipped
 * examples are held to them by a test, so a rename shows up as a failing test
 * instead of a first run that errors.
 */
export const AGY_KNOWN_MODELS: readonly { id: string; label: string }[] = [
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
  { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
  { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
]

export const agyAdapter: BrainAdapter = {
  id: 'agy',
  label: 'Antigravity',
  kind: 'cli',
  schemaEnforced: true,
  supportsSystemPrompt: false,
  relaxedSchema: true,
  note: 'Closed source, vendor account required.',

  available: () => which('agy'),

  async listModels() {
    const out = clean(await capture('agy', ['models']))
    const models = out.split('\n')
      .map(l => l.trim())
      .filter(l => l.includes('\t'))
      .map(l => {
        const [id, label] = l.split('\t')
        return { id: id.trim(), label: (label ?? id).trim() }
      })
      .filter(m => m.id && !m.id.includes(' '))
    return models.length ? models : AGY_KNOWN_MODELS.map(m => ({ ...m }))
  },

  run(req, signal) {
    return runAgy(req, signal)
  },
}

/**
 * Tier to sandbox flags. See cursor.ts: the trailing `else` used to hand write
 * access to any tier string it did not recognise, which is the opposite of what a
 * ceiling is for.
 */
export function agyTierArgs(tier: string): string[] {
  if (tier === 'full') return ['--mode', 'accept-edits']
  if (tier === 'workstation') return ['--mode', 'plan']
  return ['--sandbox']
}

function runAgy(req: TurnRequest, signal: AbortSignal): AsyncIterable<AdapterEvent> {
  const prompt = `${req.systemPrompt}\n\n---\n\n${req.userPrompt}`

  const args = [
    '-p', prompt,
    '--output-format', 'stream-json',
    '--json-schema', JSON.stringify(req.schema),
    '--disable-slash-commands',
  ]
  if (req.model) args.push('--model', req.model)
  args.push(...agyTierArgs(req.tier))
  if (req.tier !== 'reasoning' && req.workingDir) args.push('--add-dir', req.workingDir)

  return streamProcess('agy', args, signal, {
    cwd: req.workingDir ?? undefined,
    ...agyTranslator(),
  })
}

/** agy stream-json lines as AdapterEvents. Exported for recorded-line tests. */
export function agyTranslator(): Pick<StreamOpts, 'onLine' | 'onClose'> {
  let response = ''
  let failed: string | null = null
  return {
    onLine: (raw, push) => {
      const ev = raw as any
      if (ev.event === 'step_update' && ev.step_update) {
        const st = ev.step_update
        if (st.step_type === 'agent_response') {
          if (typeof st.text_delta === 'string') response = st.text_delta
          push({ type: 'activity', text: 'Writing' })
        } else if (st.step_type === 'tool_use' || st.step_type === 'tool_call') {
          push({ type: 'tool', name: st.tool_name ?? 'tool', detail: st.tool_summary ?? 'Working' })
        } else if (st.step_type === 'checkpoint' || st.step_type === 'thinking') {
          push({ type: 'activity', text: 'Thinking' })
        }
      } else if (ev.event === 'result' && ev.result) {
        if (ev.result.status === 'SUCCESS' && typeof ev.result.response === 'string') {
          response = ev.result.response
        } else if (ev.result.status && ev.result.status !== 'SUCCESS') {
          failed = String(ev.result.error ?? ev.result.status)
        }
      }
    },
    onClose: (code, stderr, push) => {
      if (!response) {
        // `||`, not `??` — see codex.ts. An empty stderr produced a blank reason.
        push({ type: 'error', message: failed || stderr.trim().slice(0, 400) || `agy exited ${code}` })
        return
      }
      // A failure after partial output is still a failure; see codex.ts.
      if (failed) push({ type: 'error', message: failed })
      let structured: unknown = null
      try { structured = JSON.parse(response) } catch { /* coerceTurn will try harder */ }
      push({ type: 'final', structured, text: response })
    },
  }
}
