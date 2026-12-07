/**
 * What the start sheet sends, worked out from what is on screen. Pure, so it is
 * tested without a browser.
 */
import { maxRounds } from '../../../server/src/types.ts'

export interface SheetState {
  mode: string
  rounds: number
  style: 'parallel' | 'pingpong'
  sealedOpening: boolean
  question: string
}

/** An open conversation needs no question; every other mode does. */
export const canStart = (s: Pick<SheetState, 'mode' | 'question'>): boolean =>
  s.mode === 'open' || !!s.question.trim()

/**
 * The request body. An open conversation always takes turns and seals nothing,
 * whatever the hidden controls were last set to. Rounds are clamped to the
 * mode's limit, so 30 picked for an open conversation does not reach the server
 * as 30 rounds of a deliberation after switching mode.
 */
export function startBody(s: SheetState): Record<string, unknown> {
  const open = s.mode === 'open'
  return {
    mode: s.mode,
    rounds: Math.min(s.rounds, maxRounds(s.mode)),
    style: open ? 'pingpong' : s.style,
    sealedOpening: open ? false : s.sealedOpening,
    question: open ? s.question.trim() : s.question,
  }
}
