// Shared vocabulary between daemon and UI. See plan §3 (turn contract) and §9 (tiers).

export type Tier = 'reasoning' | 'research' | 'workstation' | 'full'

export const TIER_ORDER: Tier[] = ['reasoning', 'research', 'workstation', 'full']

/**
 * Is this a tier?
 *
 * Every tier lookup is a Record keyed by the four names, and an unrecognised key
 * yields `undefined` rather than throwing — which in two adapters meant the
 * restrictive branch was skipped and the permissive default applied. So the
 * string has to be checked before it is stored, and the lookups have to fail
 * closed anyway. Both, not either.
 */
export const isTier = (v: unknown): v is Tier =>
  typeof v === 'string' && (TIER_ORDER as readonly string[]).includes(v)
export const TIER_LABEL: Record<Tier, string> = {
  reasoning: 'Reasoning only',
  research: 'Research tools',
  workstation: 'Workstation (read-only)',
  full: 'Full local',
}

export type Mode = 'brainstorm' | 'critique' | 'deliberation' | 'consensus' | 'research_plan' | 'conclave' | 'open'
export type Style = 'parallel' | 'pingpong'

export type Stance = 'propose' | 'support' | 'object' | 'refine' | 'question' | 'concede' | 'endorse'
export type Basis = 'reasoned' | 'computed' | 'sourced' | 'recalled'

export interface Claim {
  text: string
  basis: Basis
  refs?: string[]
  confidence?: 'low' | 'medium' | 'high'
}

/** The structured half of an agent turn (plan §3). `body` is what the bubble renders. */
export interface Turn {
  body: string
  stance: Stance
  reply_to?: string | null
  addressed_to?: string[]
  claims: Claim[]
}

export interface Agent {
  id: string
  name: string
  role: string
  avatarColor: string
  personaKey: string
  personaExtra: string
  brain: string
  model: string | null
  tierCeiling: Tier
  createdAt: number
}

export interface Room {
  id: string
  projectId: string
  name: string
  kind: 'room' | 'dm'
  tier: Tier
  createdAt: number
  memberIds: string[]
  /** The room this one was forked from, while that room exists (#101). */
  parentId: string | null
}

export interface Project {
  id: string
  name: string
  workingDir: string | null
  defaultTier: Tier
  createdAt: number
}

export interface Message {
  id: string
  roomId: string
  authorType: 'human' | 'agent' | 'system'
  authorId: string | null
  body: string
  replyTo: string | null
  round: number | null
  deliberationId: string | null
  sealed: boolean
  priority: boolean
  stance: Stance | null
  claims: Claim[]
  degraded: boolean
  brain: string | null
  model: string | null
  costUsd: number | null
  createdAt: number
  seq: number
}

export interface Deliberation {
  id: string
  roomId: string
  mode: Mode
  rounds: number
  style: Style
  sealedOpening: boolean
  status: 'running' | 'stopping' | 'stopped' | 'complete' | 'failed'
  currentRound: number
  question: string
  tier: Tier
  createdAt: number
  endedAt: number | null
}

/** Per-agent live state inside a running deliberation (plan §12, §18). */
export interface AgentActivity {
  agentId: string
  state: 'idle' | 'waiting' | 'thinking' | 'tool' | 'writing' | 'done' | 'error'
  detail: string
  round: number | null
  startedAt: number | null
}

export type ServerEvent =
  | { type: 'message'; message: Message }
  | { type: 'message.updated'; message: Message }
  | { type: 'activity'; roomId: string; activity: AgentActivity }
  | { type: 'deliberation'; deliberation: Deliberation }
  | { type: 'reveal'; roomId: string; deliberationId: string; round: number }
  | { type: 'log'; entry: LogEntry }
  | { type: 'result'; result: ResultCard }
  | { type: 'memory'; card: MemoryCard }

export interface LogEntry {
  id: number
  ts: number
  type: string
  roomId: string | null
  deliberationId: string | null
  agentId: string | null
  payload: unknown
}

// ---------- positions ledger (plan §3, §7, §20) ----------

export type PositionOp = 'assert' | 'revise' | 'withdraw' | 'endorse' | 'oppose' | 'unsure'

export interface PositionStanceRow {
  agentId: string
  op: PositionOp
  note: string
  version: number
  round: number | null
}

export interface Position {
  id: string
  roomId: string
  /** Room-scoped short handle (P1, P2…) — agents cannot cite a UUID reliably. */
  label: string
  title: string
  version: number
  text: string
  createdBy: string | null
  createdAt: number
  updatedAt: number
  /** Latest op per agent, which is what the panel and the consensus level read. */
  stances: PositionStanceRow[]
}

export type ConsensusLevel =
  | 'strong_consensus'
  | 'consensus_with_reservations'
  | 'two_positions'
  | 'no_reliable_conclusion'
  | 'evidence_required'
  | 'conclave_reached'
  | 'conclave_failed'

/**
 * A conclave's `rounds` is an emergency maximum with a floor, so a conclave
 * started at "3 rounds" still has room to negotiate. Pure, so the UI can show it.
 */
export const conclaveCap = (rounds: number | null | undefined): number => Math.max(4, rounds ?? 8)

/**
 * The most rounds a run may ask for. An open conversation's round is one short
 * message from each participant, so 20 of them is not long enough to see where
 * a conversation drifts. Pure, so the UI can show it.
 */
export const maxRounds = (mode: string | null | undefined): number => mode === 'open' ? 50 : 20

export const LEVEL_LABEL: Record<ConsensusLevel, string> = {
  strong_consensus: 'Strong consensus',
  consensus_with_reservations: 'Consensus with reservations',
  two_positions: 'Two competing positions remain',
  no_reliable_conclusion: 'No reliable conclusion',
  evidence_required: 'Additional evidence required',
  conclave_reached: 'Unanimous — conclave reached',
  conclave_failed: 'Conclave failed to reach consensus',
}

/**
 * A result card is pinned into the transcript as a system message whose body is
 * this prefix and the card's id. Everything that has to tell one from an
 * ordinary message goes through `isResultBody`.
 */
export const RESULT_PREFIX = '__result__:'
export const isResultBody = (body: string): boolean => body.startsWith(RESULT_PREFIX)

/**
 * A side room (`POST /rooms/:id/fork`) opens with one system message quoting the
 * messages it was forked from. It is the one system line the agents must see:
 * without it they start the side discussion without the context it was forked
 * for. The researcher reads the same body, so the marker is its visible first
 * line, the one forks have always written; rooms forked earlier match too. The
 * name must not span a line, so a failure notice ("<agent> could not answer:
 * ...") cannot pass for a seed whatever the agent is called.
 */
const FORK_SEED = /^Taken from \*\*(.*?)\*\*:\n/
export const forkSeedBody = (parentName: string, quoted: string): string =>
  `Taken from **${parentName}**:\n\n${quoted}`
/** The parent room's name when `body` is a fork seed, otherwise null. */
export const forkSeedSource = (body: string): string | null => FORK_SEED.exec(body)?.[1] ?? null
export const isForkSeed = (body: string): boolean => forkSeedSource(body) !== null

export interface ResultCard {
  id: string
  deliberationId: string
  roomId: string
  level: ConsensusLevel
  createdAt: number
  conclusion: string
  why: string
  commonGround: string[]
  disagreement: string[]
  alternatives: string[]
  evidence: string[]
  unknowns: string[]
  nextSteps: string[]
  /** Conclave only. */
  proposalVersion?: number
  failureReason?: string
  /**
   * False when no synthesiser wrote this card (it was stopped, timed out or had
   * no brain), so it holds only the ledger's leading title. The UI offers to
   * synthesise it then. Absent on cards from before this field existed.
   */
  narrated?: boolean
}

export interface MemoryCard {
  id: string
  agentId: string
  projectId: string | null
  roomId: string | null
  scope: 'agent' | 'project' | 'room'
  type: 'definition' | 'decision' | 'assumption' | 'rejected-hypothesis'
      | 'result' | 'open-question' | 'reference' | 'own-position' | 'user-preference'
  text: string
  status: 'proposed' | 'accepted' | 'rejected'
  sourceMessageId: string | null
  createdAt: number
  lastUsed: number | null
}

export interface Source {
  id: string
  roomId: string
  label: string
  url: string | null
  title: string
  kind: 'web' | 'file' | 'calculation' | 'dataset' | 'note'
  snapshot: string | null
  foundBy: string | null
  createdAt: number
}
