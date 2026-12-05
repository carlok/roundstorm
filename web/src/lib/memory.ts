/**
 * When a kept memory card last went into a prompt, said the way the inbox says it.
 * Pure, so it is tested without a browser.
 */
export function recalledLabel(lastUsed: number | null, now = Date.now()): string {
  if (lastUsed == null) return 'not recalled yet'
  const min = Math.floor(Math.max(0, now - lastUsed) / 60_000)
  if (min < 1) return 'recalled just now'
  if (min < 60) return `recalled ${min} min ago`
  const h = Math.floor(min / 60)
  if (h < 24) return `recalled ${h} h ago`
  const d = Math.floor(h / 24)
  if (d < 30) return `recalled ${d} day${d === 1 ? '' : 's'} ago`
  return `last recalled ${new Date(lastUsed).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
}

/** One line for the turn panel: how many kept cards went in, and how they were chosen. */
export function recallFact(m: { recalled: number; of: number; by: string } | undefined): string | null {
  if (!m || !m.of) return null
  const cards = `${m.of} kept card${m.of === 1 ? '' : 's'}`
  if (m.by === 'all') return m.of === 1 ? 'Recalled its one kept card' : `Recalled all ${cards}`
  if (m.by === 'relevance') return `Recalled ${m.recalled} of ${cards}, nearest the question`
  return `Recalled the newest ${m.recalled} of ${cards} (the embedder did not answer)`
}
