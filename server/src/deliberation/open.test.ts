/**
 * An open conversation: two agents, no question, no goal.
 *
 * The point of the mode is what is NOT in the prompt, so these assert the
 * composed context and the parsed turn rather than anything a model says.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MODE_BLURB, MODE_LABEL, composeOpenContext, modeInstruction, renderConversation } from './context.ts'
import { OPEN_TURN_SCHEMA, coerceOpenTurn } from './contract.ts'
import { forkSeedBody, maxRounds, type Agent, type Message } from '../types.ts'

const agent = (name: string, over: Partial<Agent> = {}): Agent => ({
  id: `a-${name}`, name, role: '', avatarColor: '#000', personaKey: 'skeptic', personaExtra: '',
  brain: 'claude', model: null, tierCeiling: 'reasoning', createdAt: 0, ...over,
})

const msg = (id: string, authorId: string, body: string, round: number | null,
  over: Partial<Message> = {}): Message => ({
  id, roomId: 'r1', authorType: 'agent', authorId, body, replyTo: null, round,
  deliberationId: 'd1', sealed: false, priority: false, stance: null, claims: [],
  degraded: false, brain: 'claude', model: null, costUsd: null, createdAt: 0, seq: 0, ...over,
})

// A persona and a role that would steer the talk if they leaked in.
const ada = agent('Ada', { role: 'devil\'s advocate', personaExtra: 'ALWAYS ARGUE THE OTHER SIDE' })
const bea = agent('Bea')
const roster = [ada, bea]

test('the first turn says who is talking and that there is no task, and nothing else', () => {
  const ctx = composeOpenContext({ agent: ada, roster, history: [] })
  assert.equal(ctx.systemPrompt,
    'You are Ada, an AI, in a conversation with Bea, another AI. '
    + 'There is no task, no topic and no goal. Talk about whatever you like.')
  assert.equal(ctx.userPrompt, 'The conversation has not started yet. You go first.')
  assert.deepEqual(ctx.sections.map(s => s.name), ['instruction'])
  assert.equal(ctx.omittedMessages, 0)

  // Each of these is a frame some other mode puts in front of an agent.
  const all = ctx.systemPrompt + ctx.userPrompt
  for (const frame of [/research/i, /question/i, /disagree/i, /position/i, /ledger/i, /round/i,
    /claim/i, /remember/i, /JSON/, /ALWAYS ARGUE/, /devil/, /skeptic/i]) {
    assert.doesNotMatch(all, frame, `the open prompt carries a frame: ${frame}`)
  }
})

test('later turns read the conversation as names and words, a human included', () => {
  const history = [
    msg('m1', 'a-Ada', 'Hello there.', 1),
    msg('m2', 'a-Bea', 'Hi, Ada.', 1),
    msg('h1', '', 'Mind if I listen?', null, { authorType: 'human' }),
  ]
  const ctx = composeOpenContext({ agent: ada, roster, history })
  assert.match(ctx.userPrompt, /^# The conversation so far\n\n### Ada\nHello there\.\n\n### Bea\nHi, Ada\.\n\n### Human\nMind if I listen\?/)
  assert.match(ctx.userPrompt, /\n---\n\nYour turn, Ada\. Write only your own next message\.$/)
  // The deliberation transcript's ids, round headings and stance tags stay out.
  assert.doesNotMatch(ctx.userPrompt, /\[id:|## Round|stance|Claims:/)
  assert.deepEqual(ctx.sections.map(s => s.name), ['transcript', 'instruction'])
})

test('with more than one other participant, all of them are named', () => {
  const cy = agent('Cy')
  const ctx = composeOpenContext({ agent: ada, roster: [ada, bea, cy], history: [] })
  assert.match(ctx.systemPrompt, /^You are Ada, an AI, in a conversation with Bea and Cy, other AIs\. /)
  const alone = composeOpenContext({ agent: ada, roster: [ada], history: [] })
  assert.match(alone.systemPrompt, /in a conversation with nobody else yet\./)
})

test('over the budget the oldest messages go, with a line saying so, and the newest stays', () => {
  const history = Array.from({ length: 10 }, (_, i) =>
    msg(`m${i}`, i % 2 ? 'a-Bea' : 'a-Ada', `MSG-${i} ${'x'.repeat(200)}`, i + 1))

  const all = renderConversation(history, roster, 1_000_000)
  assert.equal(all.omitted, 0)
  assert.doesNotMatch(all.text, /not shown/)

  const cut = renderConversation(history, roster, 1_000)
  assert.ok(cut.omitted > 0 && cut.omitted < 10, `omitted ${cut.omitted}`)
  assert.match(cut.text, new RegExp(`\\[The first ${cut.omitted} messages are not shown`))
  assert.ok(cut.text.includes('MSG-9 '), 'the newest message was dropped')
  assert.ok(!cut.text.includes('MSG-0 '), 'the oldest message survived a trim')
  // Exactly as much was dropped as needed: the next-oldest still fits.
  assert.ok(cut.text.includes(`MSG-${cut.omitted} `))

  const one = renderConversation(history.slice(0, 2), roster, 300)
  assert.equal(one.omitted, 1)
  assert.match(one.text, /\[The first 1 message is not shown/)

  // A single message larger than the whole budget is still shown: it is what
  // the agent is answering.
  const big = renderConversation([msg('b', 'a-Bea', 'y'.repeat(5_000), 1)], roster, 1_000)
  assert.equal(big.omitted, 0)
  assert.ok(big.text.includes('y'.repeat(5_000)))

  assert.deepEqual(renderConversation([], roster, 1_000), { text: '', omitted: 0 })
})

test('a side room\'s seed is labelled as context, and a stranger as unknown', () => {
  const seed = msg('s', '', forkSeedBody('Bearings', '> quoted line'), null, { authorType: 'system' })
  const stranger = msg('x', 'a-Gone', 'Who am I?', 1)
  const { text } = renderConversation([seed, stranger], roster, 10_000)
  assert.match(text, /### Context taken from Bearings\n/)
  assert.match(text, /### Unknown\nWho am I\?/)
})

test('an open turn keeps the message and drops everything a deliberation would record', () => {
  const t = coerceOpenTurn({
    body: '  Hi, Bea.  ', stance: 'object', reply_to: 'm1',
    claims: [{ text: 'a claim', basis: 'reasoned' }],
    position_ops: [{ op: 'assert', label: '', title: 'A position', note: 'n' }],
    memory: [{ type: 'result', text: 'something worth keeping' }],
  }, 'not used')
  assert.equal(t.turn.body, 'Hi, Bea.')
  assert.deepEqual(t.turn.claims, [])
  assert.equal(t.turn.reply_to, null)
  assert.deepEqual(t.positionOps, [])
  assert.deepEqual(t.memory, [])
  assert.equal(t.degraded, false, 'a turn with no claims is the norm here, not a degraded one')
})

test('an open turn falls back to the plain text, and is degraded only when there is none', () => {
  assert.equal(coerceOpenTurn(null, '  plain prose  ').turn.body, 'plain prose')
  assert.equal(coerceOpenTurn({ body: '   ' }, 'the text').turn.body, 'the text')
  assert.equal(coerceOpenTurn({ body: 42 }, 'the text').turn.body, 'the text')
  const empty = coerceOpenTurn(null, '  ')
  assert.equal(empty.degraded, true)
  assert.equal(empty.reason, 'empty body')
  assert.equal(empty.turn.body, '(the agent returned nothing)')
})

test('the open schema asks for the message and nothing more', () => {
  assert.deepEqual(Object.keys(OPEN_TURN_SCHEMA.properties), ['body'])
  assert.deepEqual(OPEN_TURN_SCHEMA.required, ['body'])
})

test('an open conversation may run longer than a deliberation, and is in the mode picker', () => {
  assert.equal(maxRounds('open'), 50)
  assert.equal(maxRounds('deliberation'), 20)
  assert.equal(maxRounds('conclave'), 20)
  assert.equal(maxRounds(undefined), 20)
  assert.equal(MODE_LABEL.open, 'Open conversation')
  assert.match(MODE_BLURB.open, /no goal/)
  assert.equal(modeInstruction('open', 2, 5, false), '')
})
