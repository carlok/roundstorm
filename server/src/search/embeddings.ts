/**
 * Semantic search (plan §21, §14).
 *
 * Keyword search finds a phrase you already remember. A research notebook needs
 * the other thing: "where did we talk about the onset threshold?" when the
 * transcript says "bifurcation point". So embeddings, but local ones — a search
 * index that phones a vendor would undo the whole local-first commitment, and
 * an embedding model is small enough that there is no excuse.
 *
 * Vectors live in SQLite as raw Float32 blobs and are scanned in process.
 * That is fine at notebook scale: a year of heavy use is tens of thousands of
 * messages, and a linear scan of 30k × 768 floats is a few milliseconds.
 * An ANN index would be premature.
 */
import { db, now } from '../db.ts'
import type { Message } from '../types.ts'

// Read on use, not at import: the model is part of what makes a stored vector
// comparable, and a test (or a restart with a changed setting) must see it.
const baseUrl = () => process.env.ROUNDSTORM_EMBED_URL ?? 'http://127.0.0.1:1234/v1'
const embedModel = () => process.env.ROUNDSTORM_EMBED_MODEL ?? 'text-embedding-nomic-embed-text-v1.5'

/**
 * Messages that can be indexed and are not yet, under the CURRENT model.
 *
 *  - Unrevealed sealed messages are excluded (they may not be searchable yet).
 *  - So are messages with no text: there is nothing to embed, so they would stay
 *    "pending" forever and the count would never drain.
 *  - A row stored under a different model does not count as indexed. Two models'
 *    vectors are not comparable even at the same dimension, so those rows are
 *    pending again and `indexPending` re-embeds them.
 */
const PENDING_WHERE = `m.sealed = 0 AND m.author_type != 'system' AND TRIM(m.body) != ''
  AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.message_id = m.id AND e.model = ?)`

db.exec(`
CREATE TABLE IF NOT EXISTS embeddings (
  message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vec BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_emb_room ON embeddings(room_id);
`)

export interface EmbedderStatus {
  available: boolean
  model: string
  baseUrl: string
  indexed: number
  pending: number
  note: string
}

export async function embedderStatus(): Promise<EmbedderStatus> {
  const model = embedModel()
  const indexed = (db.prepare('SELECT COUNT(*) AS c FROM embeddings WHERE model = ?').get(model) as any).c
  const pending = (db.prepare(`SELECT COUNT(*) AS c FROM messages m WHERE ${PENDING_WHERE}`).get(model) as any).c
  return {
    available: await reachable(),
    model, baseUrl: baseUrl(), indexed, pending,
    note: 'Runs entirely on this machine. Nothing is sent anywhere.',
  }
}

// Reachability is probed at most every 15 s per endpoint. De-duplication asked
// before every new-title op, so a ten-agent round paid ten probes, queued one
// behind another on the room's ledger.
let probed: { url: string; at: number; ok: boolean } | null = null
const PROBE_TTL_MS = 15_000

/**
 * fetch, sent once more if the connection drops before any answer comes back.
 *
 * fetch keeps the connection to the embedder open between requests. node:sqlite
 * is synchronous, so a burst of writes on a slow disk can stall the event loop
 * for seconds, past the embedder's keep-alive. The next request then goes down a
 * pooled socket the embedder is closing at that moment, and fails with
 * ECONNRESET or "other side closed" although the embedder is up. That one
 * failure read as "no embedder", and a turn recalled the newest cards instead of
 * the nearest. Retrying once opens a fresh connection. A refused connection, a
 * timeout or an HTTP error is a real answer and is not retried; the retry shares
 * the first attempt's signal, so it cannot extend a timeout.
 */
async function fetchEmbedder(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (e) {
    if (!droppedConnection(e)) throw e
    return await fetch(url, init)
  }
}

/** A TCP reset, and undici's "other side closed" for a socket that ended. */
const DROPPED = new Set(['ECONNRESET', 'UND_ERR_SOCKET'])
const droppedConnection = (e: unknown) =>
  DROPPED.has(String((e as { cause?: { code?: unknown } } | null)?.cause?.code))

async function reachable(): Promise<boolean> {
  const url = baseUrl()
  if (probed && probed.url === url && Date.now() - probed.at < PROBE_TTL_MS) return probed.ok
  let ok = false
  try {
    const res = await fetchEmbedder(`${url}/models`, { signal: AbortSignal.timeout(2000) })
    ok = res.ok
  } catch {
    ok = false
  }
  probed = { url, at: Date.now(), ok }
  return ok
}

/**
 * Vectors for short texts, remembered per endpoint and model. A position's text
 * rarely changes, but every new-title op re-embedded every position in the room:
 * O(P) embeddings per op, O(P²) per run. Now only texts not seen before are sent.
 * Bounded, oldest first out.
 */
const vectorCache = new Map<string, Float32Array>()
const VECTOR_CACHE_MAX = 2_000

async function embedCached(texts: string[]): Promise<Float32Array[]> {
  const keyOf = (t: string) => `${baseUrl()}\u0000${embedModel()}\u0000${t}`
  const missing = [...new Set(texts.filter(t => !vectorCache.has(keyOf(t))))]
  for (let i = 0; i < missing.length; i += 16) {
    const batch = missing.slice(i, i + 16)
    const vecs = await embed(batch)
    batch.forEach((t, j) => { if (vecs[j]) vectorCache.set(keyOf(t), vecs[j]) })
  }
  while (vectorCache.size > VECTOR_CACHE_MAX) vectorCache.delete(vectorCache.keys().next().value!)
  return texts.map(t => {
    const k = keyOf(t)
    const v = vectorCache.get(k)
    // Re-insert on use, so the eviction above drops the least recently used.
    if (v) { vectorCache.delete(k); vectorCache.set(k, v) }
    return v as Float32Array
  })
}

/** For tests: forget probes and vectors. */
export function resetEmbeddingCachesForTest() {
  probed = null
  vectorCache.clear()
}

async function embed(texts: string[]): Promise<Float32Array[]> {
  const res = await fetchEmbedder(`${baseUrl()}/embeddings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: embedModel(), input: texts }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!res.ok) throw new Error(`embedder ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const body = await res.json() as any
  // The API may return results out of order; `index` is authoritative.
  const out: Float32Array[] = new Array(texts.length)
  for (const row of body.data ?? []) {
    out[row.index ?? 0] = normalise(Float32Array.from(row.embedding))
  }
  return out
}

/** Pre-normalise so similarity is a plain dot product at query time. */
function normalise(v: Float32Array): Float32Array {
  let sum = 0
  for (const x of v) sum += x * x
  const norm = Math.sqrt(sum) || 1
  for (let i = 0; i < v.length; i++) v[i] /= norm
  return v
}

/**
 * Index whatever is not yet indexed. Safe to call repeatedly; it is incremental
 * and skips anything already stored.
 */
export async function indexPending(limit = 400): Promise<{ indexed: number; skipped: boolean }> {
  if (!await reachable()) return { indexed: 0, skipped: true }

  const model = embedModel()
  const rows = db.prepare(`SELECT m.id, m.room_id, m.body FROM messages m
    WHERE ${PENDING_WHERE}
    ORDER BY m.seq LIMIT ?`).all(model, limit) as any[]
  if (!rows.length) return { indexed: 0, skipped: false }

  const insert = db.prepare(`INSERT OR REPLACE INTO embeddings
    (message_id, room_id, model, dim, vec, created_at) VALUES (?,?,?,?,?,?)`)

  let done = 0
  // Small batches: one oversized request can time out and lose the whole run.
  for (let i = 0; i < rows.length; i += 16) {
    const batch = rows.slice(i, i + 16)
    let vecs: Float32Array[]
    try {
      vecs = await embed(batch.map(r => truncate(r.body)))
    } catch {
      break
    }
    for (let j = 0; j < batch.length; j++) {
      const v = vecs[j]
      if (!v) continue
      insert.run(batch[j].id, batch[j].room_id, model, v.length, Buffer.from(v.buffer), now())
      done++
    }
  }
  return { indexed: done, skipped: false }
}

/** Embedding models have a context limit; the opening of a turn carries its thesis. */
const truncate = (s: string) => s.trim().slice(0, 4000)

export interface SemanticHit {
  message: Message
  roomId: string
  roomName: string
  score: number
  snippet: string
}

export async function semanticSearch(
  query: string, limit = 25, opts: { roomId?: string } = {},
): Promise<SemanticHit[] | null> {
  if (query.trim().length < 3) return []
  if (!await reachable()) return null

  let qv: Float32Array
  try {
    [qv] = await embed([query.trim()])
  } catch {
    return null
  }
  if (!qv) return null

  // Only vectors from the current model are comparable with the query's, and
  // rows are streamed and reduced to the best `limit` as they arrive, so the
  // scan holds one vector at a time instead of every embedding in the database.
  const rows = db.prepare(`SELECT e.message_id, e.dim, e.vec, r.name AS room_name
    FROM embeddings e JOIN rooms r ON r.id = e.room_id
    WHERE e.model = ? ${opts.roomId ? 'AND e.room_id = ?' : ''}`)
    .iterate(...(opts.roomId ? [embedModel(), opts.roomId] : [embedModel()])) as Iterable<any>

  let best: { id: string; score: number; roomName: string }[] = []
  for (const row of rows) {
    const v = new Float32Array(row.vec.buffer, row.vec.byteOffset, row.dim)
    if (v.length !== qv.length) continue
    let dot = 0
    for (let i = 0; i < v.length; i++) dot += v[i] * qv[i]
    if (best.length < limit || dot > best[best.length - 1].score) {
      best.push({ id: row.message_id, score: dot, roomName: row.room_name })
      best.sort((a, b) => b.score - a.score)
      if (best.length > limit) best.length = limit
    }
  }

  const get = db.prepare('SELECT * FROM messages WHERE id=?')
  const hits: SemanticHit[] = []
  for (const s of best) {
    const row = get.get(s.id) as any
    if (!row) continue
    hits.push({
      message: rowToMessage(row),
      roomId: row.room_id,
      roomName: s.roomName,
      score: Number(s.score.toFixed(4)),
      snippet: row.body.trim().slice(0, 220),
    })
  }
  return hits
}

function rowToMessage(r: any): Message {
  return {
    id: r.id, roomId: r.room_id, authorType: r.author_type, authorId: r.author_id,
    body: r.body, replyTo: r.reply_to, round: r.round, deliberationId: r.deliberation_id,
    sealed: !!r.sealed, priority: !!r.priority, stance: r.stance,
    claims: safe(r.claims), degraded: !!r.degraded, brain: r.brain, model: r.model,
    costUsd: r.cost_usd, createdAt: r.created_at, seq: r.seq,
  }
}

function safe(s: string | null) {
  try { return s ? JSON.parse(s) : [] } catch { return [] }
}

/**
 * Similarity between two short texts, or null when no local embedder is running.
 * Used for position de-duplication (see ledger.ts).
 */
export async function similarity(a: string, b: string): Promise<number | null> {
  if (!await reachable()) return null
  try {
    const [va, vb] = await embed([truncate(a), truncate(b)])
    if (!va || !vb || va.length !== vb.length) return null
    let dot = 0
    for (let i = 0; i < va.length; i++) dot += va[i] * vb[i]
    return dot
  } catch {
    return null
  }
}

export interface NearestResult {
  /** The best candidate above `threshold`, if there is one. */
  hit: { id: string; score: number } | null
  /**
   * False when the embedder could not be reached.
   *
   * This used to collapse into `hit: null` alongside "nothing matched", so an
   * embedder that was simply down silently turned de-duplication off — and a room
   * in complete agreement reported as fragmented with nothing in the record
   * saying why. The caller needs to tell the two apart to say so.
   */
  available: boolean
}

/** Most similar candidate above `threshold`. Vectors are pre-normalised. */
export async function nearest(
  query: string, candidates: { id: string; text: string }[], threshold: number,
): Promise<NearestResult> {
  const scores = await rank(query, candidates)
  if (!scores) return { hit: null, available: false }
  let best: { id: string; score: number } | null = null
  for (const [id, score] of scores) {
    if (score >= threshold && (!best || score > best.score)) best = { id, score }
  }
  return { hit: best, available: true }
}

/**
 * How close each candidate is to `query`, or null when the embedder cannot be
 * reached. A candidate whose vector did not come back is left out of the map.
 * Vectors are cached, so asking again about the same texts costs no request.
 */
export async function rank(
  query: string, candidates: { id: string; text: string }[],
): Promise<Map<string, number> | null> {
  if (!candidates.length) return new Map()
  if (!await reachable()) return null
  try {
    const vecs = await embedCached([truncate(query), ...candidates.map(c => truncate(c.text))])
    const qv = vecs[0]
    if (!qv) return null
    const scores = new Map<string, number>()
    candidates.forEach((c, i) => {
      const v = vecs[i + 1]
      if (!v || v.length !== qv.length) return
      let dot = 0
      for (let j = 0; j < v.length; j++) dot += v[j] * qv[j]
      scores.set(c.id, dot)
    })
    return scores
  } catch {
    return null
  }
}
