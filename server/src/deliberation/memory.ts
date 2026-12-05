/**
 * Which kept memory cards an agent recalls on a turn.
 *
 * At most RECALL_LIMIT go into a prompt. They used to be simply the newest, so
 * once an agent had kept more than that in a project, the older cards never came
 * back however closely they bore on the question in front of the room. Past the
 * limit, the cards nearest the room's question now win, judged by the same local
 * embedder that serves search. Without it, it is the newest, as before, and the
 * turn's log says which of the two happened.
 *
 * Within the limit every card goes in and nothing is asked of the embedder.
 */
import type { MemoryCard } from '../types.ts'
import { listMemory } from '../db.ts'
import { rank } from '../search/embeddings.ts'

export const RECALL_LIMIT = 25

/** Choosing cards must not hold up a turn; past this the newest go in. */
const RANK_TIMEOUT_MS = 10_000

export type RecallBasis = 'all' | 'relevance' | 'recency'

export interface Recall {
  cards: MemoryCard[]
  /** How many cards this agent has kept in the project. */
  of: number
  /** all: within the limit. relevance: nearest the question. recency: newest, the embedder being unavailable. */
  by: RecallBasis
}

type Ranker = typeof rank

export async function recallMemory(
  agentId: string, projectId: string, question: string,
  opts: { ranker?: Ranker; timeoutMs?: number } = {},
): Promise<Recall> {
  const kept = listMemory({ agentId, status: 'accepted', projectId })
  if (kept.length <= RECALL_LIMIT) return { cards: kept, of: kept.length, by: 'all' }

  const scores = await within(
    (opts.ranker ?? rank)(question, kept.map(c => ({ id: c.id, text: c.text }))),
    opts.timeoutMs ?? RANK_TIMEOUT_MS,
  )
  if (!scores?.size) return { cards: kept.slice(0, RECALL_LIMIT), of: kept.length, by: 'recency' }

  // Equal scores keep the newest first; a card the embedder returned nothing for goes last.
  const cards = kept
    .map((card, i) => ({ card, i, score: scores.get(card.id) ?? -Infinity }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, RECALL_LIMIT)
    .map(x => x.card)
  return { cards, of: kept.length, by: 'relevance' }
}

/** The promise's value, or null if it fails or takes longer than `ms`. */
function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms)
    timer.unref?.()
    p.then(v => { clearTimeout(timer); resolve(v) }, () => { clearTimeout(timer); resolve(null) })
  })
}
