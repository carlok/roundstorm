/**
 * A side room's result, cited into the room it was forked from (#101).
 *
 * Pure and free of the database, because the interface uses the same rendering
 * for "Copy result" and needs `isCitation` to keep a citation from becoming the
 * next run's default question.
 */
import { LEVEL_LABEL, type ResultCard } from '../types.ts'

export function resultToMarkdown(c: ResultCard): string {
  const list = (title: string, items: string[]) =>
    items.length ? `\n### ${title}\n\n${items.map(i => `- ${i}`).join('\n')}\n` : ''
  return [
    `## Result — ${LEVEL_LABEL[c.level] ?? c.level}`,
    c.failureReason ? `\n> ${c.failureReason}\n` : '',
    `\n### Best current conclusion\n\n${c.conclusion}\n`,
    c.why ? `\n### Why\n\n${c.why}\n` : '',
    list('Common ground', c.commonGround),
    list('Remaining disagreement', c.disagreement),
    list('Alternative hypotheses', c.alternatives),
    list('Evidence', c.evidence),
    list('Unknowns', c.unknowns),
    list('Recommended next steps', c.nextSteps),
  ].filter(Boolean).join('')
}

const HEAD = '**Cited from the side room'

/**
 * Posted as the person's own message, so the parent's agents read it in their
 * next run the way they read anything else that person says.
 */
export const citationBody = (sideRoom: string, card: ResultCard): string =>
  `${HEAD} “${sideRoom}”**\n\n${resultToMarkdown(card)}`

export const isCitation = (body: string): boolean => body.startsWith(HEAD)
