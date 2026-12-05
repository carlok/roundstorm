/**
 * Which kept memory cards a turn recalls, against a stand-in embedder.
 *
 * The stand-in maps text to a 3-vector by keyword, so which card is nearer a
 * question is known in advance. Bearing cards are kept first and pump cards
 * after, so "the newest" and "the nearest a bearing question" pick different
 * sets, and a test can tell which rule ran.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'

process.env.ROUNDSTORM_DATA = mkdtempSync(join(tmpdir(), 'rs-recall-'))

let server: Server
let embedUrl = ''
let embedRequests = 0
const vecFor = (t: string) => [/bearing/i.test(t) ? 1 : 0, /pump/i.test(t) ? 1 : 0, 0.1]

before(async () => {
  server = createServer((req, res) => {
    if (req.url?.endsWith('/models')) { res.end('{"data":[]}'); return }
    embedRequests++
    let body = ''
    req.on('data', d => { body += d })
    req.on('end', () => {
      const { input } = JSON.parse(body)
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: input.map((t: string, index: number) => ({ index, embedding: vecFor(t) })) }))
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  embedUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`
  process.env.ROUNDSTORM_EMBED_URL = embedUrl
  process.env.ROUNDSTORM_EMBED_MODEL = 'stand-in'
})
after(() => { server.close() })

const db = await import('../db.ts')
const { recallMemory, RECALL_LIMIT } = await import('./memory.ts')
const { resetEmbeddingCachesForTest } = await import('../search/embeddings.ts')
const { registerAdapter } = await import('../adapters/registry.ts')
const { makeStubBrain } = await import('../adapters/stub.ts')
const { startDeliberation } = await import('./scheduler.ts')

const project = db.createProject('Recall')
let seq = 0
const newAgent = (brain = 'claude') => db.createAgent({
  name: `R${seq++}`, role: '', avatarColor: '#000', personaKey: 'skeptic', personaExtra: '',
  brain, model: 'stub-1', tierCeiling: 'reasoning',
} as never)

/** Keep `n` cards for an agent, oldest first, each with a unique marker. */
function keep(agentId: string, n: number, topic: string, projectId: string | null = project.id) {
  return Array.from({ length: n }, (_, i) => {
    const c = db.proposeMemory({
      agentId, projectId, roomId: null, scope: 'project', type: 'result',
      text: `${topic} finding ${topic.toUpperCase()}-${i}`, sourceMessageId: null,
    })
    db.setMemoryStatus(c.id, 'accepted')
    return c
  })
}

/** 10 bearing cards, then 20 newer pump cards: 30 in all, past the limit. */
function crowded(agentId: string) {
  const bearings = keep(agentId, 10, 'bearing')
  const pumps = keep(agentId, 20, 'pump')
  return { bearings, pumps }
}

const QUESTION = 'Why does the bearing run hot?'

test('within the limit every kept card goes in, and the embedder is not asked', async () => {
  const agent = newAgent()
  keep(agent.id, 3, 'pump')
  // Neither proposals, rejections, other agents' cards nor another project's count.
  db.proposeMemory({ agentId: agent.id, projectId: project.id, roomId: null, scope: 'project',
    type: 'result', text: 'still waiting in the inbox', sourceMessageId: null })
  const gone = keep(agent.id, 1, 'forgotten')[0]
  db.setMemoryStatus(gone.id, 'rejected')
  keep(newAgent().id, 30, 'bearing')
  keep(agent.id, 30, 'bearing', db.createProject('Elsewhere').id)

  embedRequests = 0
  const r = await recallMemory(agent.id, project.id, QUESTION)
  assert.equal(r.by, 'all')
  assert.equal(r.of, 3)
  assert.equal(r.cards.length, 3)
  assert.equal(embedRequests, 0, 'the embedder was asked although every card fits')
})

test('past the limit the cards nearest the question win over the newest', async () => {
  resetEmbeddingCachesForTest()
  const agent = newAgent()
  const { bearings } = crowded(agent.id)
  const r = await recallMemory(agent.id, project.id, QUESTION)
  assert.equal(r.by, 'relevance')
  assert.equal(r.of, 30)
  assert.equal(r.cards.length, RECALL_LIMIT)
  const ids = new Set(r.cards.map(c => c.id))
  assert.ok(bearings.every(b => ids.has(b.id)), 'an old card on the question was left out for a newer one off it')
  assert.match(r.cards[0].text, /bearing/, 'the nearest card should come first')
  // Among equally near cards, the newest still win.
  assert.equal(r.cards[0].id, bearings.at(-1)!.id)

  embedRequests = 0
  await recallMemory(agent.id, project.id, QUESTION)
  assert.equal(embedRequests, 0, 'the next turn embedded the same cards again')
})

test('with the embedder down the newest go in, and the recall says so', async () => {
  const agent = newAgent()
  crowded(agent.id)
  const newest = db.listMemory({ agentId: agent.id, status: 'accepted', projectId: project.id }).slice(0, RECALL_LIMIT)
  process.env.ROUNDSTORM_EMBED_URL = 'http://127.0.0.1:9/v1'
  resetEmbeddingCachesForTest()
  try {
    const r = await recallMemory(agent.id, project.id, QUESTION)
    assert.equal(r.by, 'recency')
    assert.deepEqual(r.cards.map(c => c.id), newest.map(c => c.id))
  } finally {
    process.env.ROUNDSTORM_EMBED_URL = embedUrl
    resetEmbeddingCachesForTest()
  }
})

// Its own deadline: without the cut-off under test, this would hang the suite.
test('an embedder that hangs or fails does not hold up the turn', { timeout: 5_000 }, async () => {
  const agent = newAgent()
  crowded(agent.id)
  const hung = await recallMemory(agent.id, project.id, QUESTION,
    { ranker: () => new Promise(() => {}), timeoutMs: 30 })
  assert.equal(hung.by, 'recency')
  assert.equal(hung.cards.length, RECALL_LIMIT)
  const failed = await recallMemory(agent.id, project.id, QUESTION,
    { ranker: () => Promise.reject(new Error('boom')) })
  assert.equal(failed.by, 'recency')
})

test('a run recalls the nearest cards, logs how, and marks only those as used', async () => {
  resetEmbeddingCachesForTest()
  const stub = makeStubBrain({ id: 'stub-recall' })
  const unregister = registerAdapter(stub.adapter)
  const agent = newAgent('stub-recall')
  const { bearings, pumps } = crowded(agent.id)
  const room = db.createRoom(project.id, 'Recall room', 'room', [agent.id], 'reasoning')
  const started = Date.now()
  await startDeliberation(db.createDeliberation({
    roomId: room.id, mode: 'deliberation', rounds: 1, style: 'parallel',
    sealedOpening: false, status: 'running', currentRound: 0,
    question: QUESTION, tier: 'reasoning',
  } as never))
  unregister()

  const prompt = stub.calls.find(c => !/neutral rapporteur/i.test(c.systemPrompt))!.userPrompt
  assert.match(prompt, /# What you remember from earlier work/)
  for (const b of bearings) assert.ok(prompt.includes(b.text), `"${b.text}" was not recalled`)

  const used = new Map(db.listMemory({ agentId: agent.id }).map(c => [c.id, c.lastUsed]))
  for (const b of bearings) assert.ok((used.get(b.id) ?? 0) >= started, 'a recalled card was not marked as used')
  // The five oldest pump cards are the ones the limit left out.
  for (const p of pumps.slice(0, 5)) assert.equal(used.get(p.id), null, 'a card that stayed out was marked as used')

  const turn = db.listEvents(room.id).find(e => e.type === 'turn.started' && e.agentId === agent.id)!
  assert.deepEqual((turn.payload as any).memory, { recalled: RECALL_LIMIT, of: 30, by: 'relevance' })
})
