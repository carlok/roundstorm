import type { Agent, Message } from '../types.ts'

// One renderer for "Copy result" and for citing a result into a parent room.
export { resultToMarkdown } from '../../../server/src/deliberation/citation.ts'

/**
 * Copy semantics matter more here than in an ordinary chat app: people move
 * equations and derivations out of this transcript into papers and notebooks.
 * ⌘C must yield source, not glyphs, and never the UI's own chips.
 */
export function messageToMarkdown(m: Message, agent: Agent | null): string {
  const who = m.authorType === 'human' ? 'You' : agent?.name ?? 'Unknown'
  const brain = agent ? ` (${agent.brain}${agent.model ? `/${agent.model}` : ''})` : ''
  const round = m.round != null ? ` · Round ${m.round}` : ''
  const claims = m.claims.length
    ? '\n\n' + m.claims.map(c => `- [${c.basis}] ${c.text}`).join('\n')
    : ''
  return `**${who}**${brain}${round}\n\n${m.body.trim()}${claims}`
}

export function transcriptToMarkdown(
  messages: Message[], agentOf: (id: string | null) => Agent | null,
): string {
  const out: string[] = []
  let round: number | null = null
  for (const m of messages) {
    if (m.round !== round && m.round != null) {
      out.push(`\n## Round ${m.round}\n`)
      round = m.round
    }
    out.push(messageToMarkdown(m, agentOf(m.authorId)))
  }
  return out.join('\n\n')
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // The async clipboard API needs a secure context; this keeps ⌘C working
    // over plain http://localhost.
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  }
}
