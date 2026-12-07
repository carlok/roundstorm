/**
 * Context composition (plan §5.3).
 *
 * Roundstorm owns the context and rebuilds it every turn. CLI session state is
 * used only within a turn, never for room history — which is exactly why a
 * brain vendor disappearing costs nothing but a dropdown entry (plan §19.7).
 *
 * Everything assembled here is recorded so the UI can answer "what did Alice
 * see?" for any message.
 */
import type { Agent, Deliberation, MemoryCard, Message, Mode, Room } from '../types.ts'
import { personaByKey } from './personas.ts'
import { PROMPT_CONTRACT } from './contract.ts'
import { renderLedger } from './ledger.ts'
import { RECALL_LIMIT } from './memory.ts'
import { conclaveCap, forkSeedSource } from '../types.ts'
import { listMemory, listSources } from '../db.ts'

export const MODE_LABEL: Record<Mode, string> = {
  brainstorm: 'Brainstorm',
  critique: 'Critique',
  deliberation: 'Deliberation',
  consensus: 'Consensus',
  research_plan: 'Research Plan',
  conclave: 'Conclave',
  open: 'Open conversation',
}

export const MODE_BLURB: Record<Mode, string> = {
  brainstorm: 'Maximise useful diversity; avoid premature convergence.',
  critique: 'Try to break the proposal on the table.',
  deliberation: 'Competing approaches, mutual criticism, converge where justified.',
  consensus: 'Seek the strongest shared conclusion; state residual disagreement precisely.',
  research_plan: 'Turn the question into hypotheses, subproblems and experiments.',
  conclave: 'Do not finish until every participant endorses one position.',
  open: 'No question and no goal: they take turns talking about whatever they like.',
}

/** Per-round instruction. Modes differ here, in termination, and in synthesis — nowhere else (plan §7). */
export function modeInstruction(mode: Mode, round: number, totalRounds: number, sealed: boolean): string {
  const opening = sealed && round === 1
  if (opening) {
    return `This is the sealed opening round. You cannot see anyone else's answer, and they cannot see yours.
Commit an independent position on the question. Be specific enough to be wrong.
Do not hedge toward what you imagine the others will say.`
  }

  const closing = round === totalRounds
  const common = closing
    ? `This is the final round. Consolidate: state where you now stand and why, including anything you have conceded.
Do not manufacture agreement to tidy things up — an unresolved disagreement is a legitimate result.`
    : `Engage with what the others actually said. Quote or name the specific claim you are responding to.`

  switch (mode) {
    case 'brainstorm':
      return `${common}
Diverge. Do not restate an idea already on the table — extend it, cross it with another, or open a new line.
Offer at least one option nobody has raised.`
    case 'critique':
      return `${common}
Attack the proposal. Look for counterexamples, hidden assumptions, logical errors, missing evidence, edge cases, failure modes.
Every objection must name what evidence or argument would resolve it.`
    case 'deliberation':
      return `${common}
Advance your position and engage the strongest argument against it.
Revise openly when you have been beaten; say what changed your mind.`
    case 'consensus':
      return `${common}
Look for genuine shared ground and name it precisely. Where you still differ, state the disagreement sharply rather than blurring it.`
    case 'research_plan':
      return `${common}
Convert uncertainty into concrete work: hypotheses, mathematical subproblems, experiments, simulations, literature to check, falsification tests.
Prioritise by what would discriminate fastest between the live possibilities.`
    // Not reached by a real conclave, which always passes its own chair, devil or
    // endorse instruction. Kept because the switch must cover every mode, and it
    // is the sensible fallback if a caller ever omits the role.
    case 'conclave':
      return `${common}
You are in conclave: the room cannot finish until every participant endorses one position.
Move toward a jointly endorsable statement, but do not endorse something you believe is wrong.`
    // Not reached: an open conversation's turn is composed by composeOpenContext,
    // which gives no per-round instruction at all.
    case 'open':
      return ''
  }
}

export interface ComposedContext {
  systemPrompt: string
  userPrompt: string
  sections: { name: string; chars: number }[]
  /** Transcript messages left out to stay inside the history budget. */
  omittedMessages: number
}

export function composeContext(args: {
  agent: Agent
  room: Room
  roster: Agent[]
  deliberation: Deliberation
  round: number
  history: Message[]
  steers: Message[]
  schemaEnforced: boolean
  extraInstruction?: string
  mentioned?: boolean
  /** The adapter appends its own output-format instruction (see BrainAdapter.promptsOwnContract). */
  ownContract?: boolean
  /** Characters of transcript allowed; defaults to HISTORY_BUDGET_CHARS. */
  historyBudget?: number
  /** The kept cards this turn recalls (see recallMemory); the newest RECALL_LIMIT when absent. */
  memory?: MemoryCard[]
}): ComposedContext {
  const { agent, room, roster, deliberation, round, history, steers, schemaEnforced } = args
  const persona = personaByKey(agent.personaKey)

  const others = roster.filter(a => a.id !== agent.id)
  // A custom persona's contract is whatever the user wrote; a template's is the
  // template plus anything the user added on top.
  const custom = agent.personaKey === 'custom'
  const contract = custom ? agent.personaExtra.trim() : persona.contract
  const extra = custom ? '' : agent.personaExtra.trim()

  const systemParts = [
    `You are ${agent.name}${agent.role ? `, ${agent.role}` : ''}, a researcher in a multi-agent research room.`,
    ``,
    `## Your standing instructions (${custom ? agent.role || 'custom' : persona.label})`,
    contract || 'Reason carefully and say what you actually think.',
    extra ? `\n${extra}` : '',
    ``,
    `## The room`,
    `Room: ${room.name}`,
    `Other participants: ${others.length ? others.map(a => `${a.name} (${personaByKey(a.personaKey).label})`).join(', ') : 'none yet'}`,
    `A human researcher is present and may intervene at any time. Their messages take priority.`,
    ``,
    `## How to behave here`,
    `- You are talking to colleagues, not writing a report. Be direct and concrete.`,
    `- Disagree when you disagree. Agreeing to be agreeable is the failure mode of this format.`,
    // The one place this rule is stated. It used to be repeated in the sources
    // section and in the prompted contract as well, paid for on every turn.
    `- Say plainly whether something is reasoned, computed, retrieved, or recalled. Never present a guess as evidence. Mark a claim "sourced" only if you retrieved the source in this session, and cite its label.`,
    `- Length: a few tight paragraphs. Nobody reads a wall of text five times per round.`,
    `- Do not restate the question back at the room. Do not summarise the discussion unless asked.`,
  ]
  // An adapter that writes its own output instruction (the OpenAI-compatible ones
  // without json_schema) must not also get this one: DeepSeek was told both
  // "message, then a fenced block" and "a single JSON object and nothing else".
  if (!schemaEnforced && !args.ownContract) systemParts.push('', PROMPT_CONTRACT)
  const systemPrompt = systemParts.filter(Boolean).join('\n')

  const sections: { name: string; chars: number }[] = []
  const add = (name: string, text: string) => {
    if (text.trim()) sections.push({ name, chars: text.length })
    return text
  }

  const header = add('question', [
    `# Research question`,
    deliberation.question,
    ``,
    `Mode: ${MODE_LABEL[deliberation.mode]} — ${MODE_BLURB[deliberation.mode]}`,
    // A conclave's round count is a cap with a floor, so "Round 4 of 3" was possible.
    `Round ${round} of ${deliberation.mode === 'conclave' ? `at most ${conclaveCap(deliberation.rounds)}` : deliberation.rounds}. Style: ${deliberation.style === 'parallel' ? 'parallel (everyone answers at once)' : 'ping-pong (sequential)'}.`,
  ].join('\n'))

  const memory = add('memory', renderMemory(
    args.memory ?? listMemory({ agentId: agent.id, status: 'accepted', projectId: room.projectId }).slice(0, RECALL_LIMIT)))
  // A sealed round is written blind, and that has to include the ledger: in
  // ping-pong, or in a round 1 repeated after an interrupt, it already holds
  // what peers committed earlier in this very round. Only positions that existed
  // before this run are shown, without anyone's stances.
  const sealedRound = deliberation.sealedOpening && round === 1
  const ledger = add('ledger', renderLedger(room.id, roster, deliberation.id,
    sealedRound ? { sealedSince: deliberation.createdAt } : {}))
  const sources = add('sources', renderSources(room.id))
  const rendered = renderHistoryWithin(history, roster, args.historyBudget ?? HISTORY_BUDGET_CHARS,
    { currentDeliberationId: deliberation.id })
  const transcript = add('transcript', rendered.text)
  const steerText = add('steer', steers.length
    ? [`# PRIORITY — from the human researcher`,
       ...steers.map(s => s.body.trim()),
       args.mentioned
         ? `They addressed you by name. Answer it directly.`
         : `Address this before anything else. If it names another participant, let them answer it; engage only with the part that bears on your own position.`,
      ].join('\n\n')
    : '')

  const instruction = add('instruction', [
    `# Your turn`,
    args.extraInstruction
      ?? modeInstruction(deliberation.mode, round, deliberation.rounds, deliberation.sealedOpening),
    ``,
    `Reply as ${agent.name}. Write only your own message — never speak for another participant.`,
    // Agents engage by name in prose but skip the reply_to field unless told
    // plainly; without it the transcript is a stack of essays, not a conversation.
    round > 1
      ? `If your message is mainly a response to one specific message above, set "reply_to" to that message's id (shown as [id: ...]). Use "" only when addressing the room as a whole.`
      : '',
    // Agents reliably open a near-duplicate rather than endorsing a peer's
    // position, which fragments the ledger and makes the computed consensus
    // level read as disagreement where there is none. It has to be said
    // bluntly, and only makes sense once a shared ledger actually exists.
    // A conclave role instruction already says which op to use on which
    // position; the generic paragraph after it only contradicted it.
    args.extraInstruction ? ''
    : round === 1 && deliberation.sealedOpening
      ? `Record your position in "position_ops": give it a title and use op "assert".`
      : `Record where you stand in "position_ops".
**Before opening a new position, read the ledger above.** If an existing position already says what you mean, endorse it (op "endorse") or sharpen it (op "revise") — do NOT open a near-duplicate under a new title. Two entries for one idea make the record unreadable and misreport the room as more divided than it is.
Open a new position only for a genuinely distinct claim. Use op "oppose" on positions you reject, and say what would change your mind.
If you are abandoning something you argued for earlier, set your stance to "concede" and say what changed your mind. That is a result, not a loss, and it is the single most useful thing a reader can learn from a round.`,
  ].filter(Boolean).join('\n'))

  const userPrompt = [header, memory, ledger, sources, transcript, steerText, instruction]
    .filter(s => s.trim()).join('\n\n---\n\n')

  return { systemPrompt, userPrompt, sections, omittedMessages: rendered.omitted }
}

/**
 * A turn in an open conversation: who is talking, what has been said, and
 * nothing else.
 *
 * Everything composeContext adds is a frame, and a frame steers: a research
 * question, "disagree when you disagree", a ledger of positions, remembered
 * cards, a round count, an output contract asking for claims. Two agents given
 * any of that argue a case. Here they get their names, the fact that there is
 * no task, and the transcript. Personas are left out for the same reason. A
 * human who writes in shows up in the transcript like anyone else.
 */
export function composeOpenContext(args: {
  agent: Agent
  roster: Agent[]
  history: Message[]
  /** Characters of transcript allowed; defaults to HISTORY_BUDGET_CHARS. */
  historyBudget?: number
}): ComposedContext {
  const { agent, roster, history } = args
  const others = roster.filter(a => a.id !== agent.id).map(a => a.name)
  const peers = others.length === 0 ? 'nobody else yet'
    : others.length === 1 ? `${others[0]}, another AI`
    : `${others.slice(0, -1).join(', ')} and ${others[others.length - 1]}, other AIs`
  const systemPrompt = `You are ${agent.name}, an AI, in a conversation with ${peers}. `
    + 'There is no task, no topic and no goal. Talk about whatever you like.'

  const sections: { name: string; chars: number }[] = []
  const add = (name: string, text: string) => {
    if (text.trim()) sections.push({ name, chars: text.length })
    return text
  }
  const rendered = renderConversation(history, roster, args.historyBudget ?? HISTORY_BUDGET_CHARS)
  const transcript = add('transcript', rendered.text)
  const instruction = add('instruction', transcript
    ? `Your turn, ${agent.name}. Write only your own next message.`
    : 'The conversation has not started yet. You go first.')

  const userPrompt = [transcript, instruction].filter(s => s.trim()).join('\n\n---\n\n')
  return { systemPrompt, userPrompt, sections, omittedMessages: rendered.omitted }
}

/**
 * The transcript as a plain conversation: a name and what they said, oldest
 * first. Over the budget the oldest messages go, with one line saying so, and
 * the newest is always kept since it is what the agent is answering.
 */
export function renderConversation(history: Message[], roster: Agent[], budget: number): Rendered {
  if (!history.length) return { text: '', omitted: 0 }
  const nameOf = (m: Message) => {
    if (m.authorType === 'human') return 'Human'
    const from = m.authorType === 'system' ? forkSeedSource(m.body) : null
    if (from != null) return `Context taken from ${from}`
    return roster.find(a => a.id === m.authorId)?.name ?? 'Unknown'
  }
  const blocks = history.map(m => `### ${nameOf(m)}\n${m.body.trim()}\n`)
  let used = blocks.reduce((n, b) => n + b.length + 1, 0)
  let start = 0
  while (used > budget && start < blocks.length - 1) used -= blocks[start++].length + 1

  const lines = ['# The conversation so far', '']
  if (start) {
    lines.push(`[The first ${start} message${start === 1 ? ' is' : 's are'} not shown, to keep this prompt a manageable size.]`, '')
  }
  lines.push(...blocks.slice(start))
  return { text: lines.join('\n'), omitted: start }
}

/**
 * What this agent remembers — accepted cards from this project only.
 *
 * Proposals live in the inbox until a human keeps them. Cards are proposed with
 * `scope: 'project'`, but nothing filtered on it, so an accepted card from any
 * project was injected into every room the agent joined. A conclusion from
 * unrelated work is worse than no memory: it reads as established context and
 * nobody in the room can tell where it came from.
 */
function renderMemory(cards: MemoryCard[]): string {
  if (!cards.length) return ''
  return ['# What you remember from earlier work', '',
    ...cards.map(c => `- [${c.type}] ${c.text}`)].join('\n')
}

function renderSources(roomId: string): string {
  const sources = listSources(roomId)
  if (!sources.length) return ''
  return ['# Sources gathered in this room',
    'Cite these by label in your claims.', '',
    ...sources.flatMap(s => {
      const line = `- **${s.label}** ${s.title}${s.url ? ` — ${s.url}` : ''}`
      // Text the researcher pasted in is the evidence itself: without it the
      // agents saw only a title. Agents' own sources stay one line each.
      if (s.foundBy || !s.snapshot) return [line]
      const excerpt = s.snapshot.length > 1500 ? `${s.snapshot.slice(0, 1500)}…` : s.snapshot
      return [line, ...excerpt.split('\n').map(l => `  > ${l}`)]
    })].join('\n')
}

/**
 * How much transcript one turn may carry, in characters (about a quarter as many
 * tokens). Every turn re-sends the whole discussion, so n agents over r rounds is
 * n·r turns each carrying up to n·r messages: without a cap, cost grows with the
 * square of the room's length. Override with ROUNDSTORM_HISTORY_CHARS.
 */
export const HISTORY_BUDGET_CHARS = (() => {
  const n = Number(process.env.ROUNDSTORM_HISTORY_CHARS)
  return Number.isFinite(n) && n >= 2_000 ? Math.floor(n) : 60_000
})()

interface Rendered { text: string; omitted: number }

/** Most characters of one-line summaries a trimmed transcript may carry. */
const DIGEST_CHARS = 6_000

/** "- Alice, round 2 [oppose]: the first sentence, cut short." */
function digestLine(m: Message, nameOf: (m: Message) => string): string {
  const flat = m.body.replace(/\s+/g, ' ').trim()
  const firstSentence = /^.*?[.!?](?=\s|$)/.exec(flat)?.[0] ?? flat
  const gist = firstSentence.length > 140 ? `${firstSentence.slice(0, 137)}...` : firstSentence
  const where = m.round != null ? `, round ${m.round}` : ''
  return `- ${nameOf(m)}${where}${m.stance ? ` [${m.stance}]` : ''}: ${gist}`
}

function renderMessage(m: Message, nameOf: (m: Message) => string): string[] {
  const lines: string[] = []
  const reply = m.replyTo ? ` (replying to ${m.replyTo})` : ''
  lines.push(`### ${nameOf(m)} [id: ${m.id}]${reply}`)
  lines.push(m.body.trim())
  if (m.claims.length) {
    lines.push('', 'Claims: ' + m.claims.map(c => `[${c.basis}] ${c.text}`).join(' | '))
  }
  lines.push('')
  return lines
}

/**
 * Render the discussion within a budget.
 *
 * Under the budget the output is the whole transcript, unchanged. Over it, the
 * oldest messages are dropped and one visible marker stands where they were, so
 * the agent knows it is not seeing everything. Three things are never dropped:
 * anything from the most recent round (it is what the agent is answering),
 * anything a human wrote (their steers outrank the rest), and a side room's fork
 * seed (the messages the researcher chose to open it with). The ledger is rendered
 * separately and still carries every position the omitted messages raised.
 *
 * Only removes. Nothing is added from a round the caller excluded, so round
 * isolation is untouched.
 */
export function renderHistoryWithin(
  history: Message[], roster: Agent[], budget: number,
  opts: { currentDeliberationId?: string } = {},
): Rendered {
  if (!history.length) return { text: '', omitted: 0 }
  const current = opts.currentDeliberationId
  // A side room's fork seed has no author: under the roster lookup it read as
  // "Unknown". Only a system message can be one, so an agent who happens to
  // write its opening line keeps their own name.
  const seedFrom = (m: Message) => m.authorType === 'system' ? forkSeedSource(m.body) : null
  const nameOf = (m: Message) => {
    if (m.authorType === 'human') return 'Human researcher'
    const from = seedFrom(m)
    if (from != null) return `Context taken from ${from} when this side room was opened`
    return roster.find(a => a.id === m.authorId)?.name ?? 'Unknown'
  }

  const blocks = history.map(m => renderMessage(m, nameOf).join('\n'))
  const size = (i: number) => blocks[i].length + 1
  let used = blocks.reduce((n, _b, i) => n + size(i), 0)

  const keep = new Set<number>(history.map((_m, i) => i))
  // "The newest round" means this run's. Counting every message, a room's earlier
  // run with more rounds would pin ITS last round and let the round the agent is
  // actually answering be trimmed away.
  const inScope = (m: Message) => !current || m.deliberationId === current
  const rounds = history.filter(inScope).map(m => m.round).filter((r): r is number => r != null)
  const newest = rounds.length ? Math.max(...rounds) : null
  // A fork seed is pinned like a human message: the researcher chose it, and as
  // the side room's oldest message it would otherwise be the first to go.
  const pinned = (m: Message) =>
    m.authorType === 'human' || seedFrom(m) != null
      || (newest != null && inScope(m) && m.round === newest)

  // Dropped messages are not gone without trace: each leaves one line saying who
  // spoke, in which round, with what stance and the gist. That is a fraction of
  // the message, and it keeps the thread of the discussion readable. The lines get
  // a share of the budget, so the total still fits.
  let digestLeft = used > budget ? Math.min(DIGEST_CHARS, Math.floor(budget * 0.15)) : 0
  const target = budget - digestLeft

  for (let i = 0; i < history.length && used > target; i++) {
    if (pinned(history[i])) continue
    keep.delete(i)
    used -= size(i)
  }

  const lines = ['# Discussion so far', '']
  let lastRound: string | null = null
  // Earlier deliberations in this room are shown in full but labelled, so their
  // "Round 2" is never mistaken for this run's.
  const earlier = (m: Message) => !!current && !!m.deliberationId && m.deliberationId !== current
  let lastRun: string | null = null
  let run: Message[] = []
  let omitted = 0
  const flush = () => {
    if (!run.length) return
    const n = run.length
    lines.push(`[${n} earlier message${n === 1 ? '' : 's'} omitted to keep this prompt a manageable size; one line each below. The ledger above still records every position they raised.]`)
    // Newest first into the allowance, so if it runs out it is the oldest that go.
    const kept: string[] = []
    for (const m of [...run].reverse()) {
      const line = digestLine(m, nameOf)
      if (line.length + 1 > digestLeft) break
      digestLeft -= line.length + 1
      kept.unshift(line)
    }
    if (kept.length < n) lines.push(`- (${n - kept.length} older not listed)`)
    lines.push(...kept, '')
    run = []
  }
  history.forEach((m, i) => {
    // Label the run before anything from it, kept or digested, so a trimmed
    // earlier run is still recognisable as earlier.
    if (current && m.deliberationId && m.deliberationId !== lastRun) {
      flush()
      lines.push(earlier(m)
        ? '## Earlier in this room: a previous deliberation, on its own question'
        : '## This deliberation', '')
      lastRun = m.deliberationId
      lastRound = null
    }
    if (!keep.has(i)) { run.push(m); omitted++; return }
    flush()
    const key = `${m.deliberationId}|${m.round}`
    if (m.round != null && key !== lastRound) {
      lines.push(`## Round ${m.round}`, '')
      lastRound = key
    }
    lines.push(blocks[i])
  })
  flush()
  return { text: lines.join('\n'), omitted }
}

