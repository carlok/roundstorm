import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recallFact, recalledLabel } from './memory.ts'

const NOW = Date.UTC(2026, 11, 5, 12, 0)
const ago = (ms: number) => NOW - ms
const MIN = 60_000, H = 60 * MIN, D = 24 * H

test('a card nobody recalled says so, and recent ones say how long ago', () => {
  assert.equal(recalledLabel(null, NOW), 'not recalled yet')
  assert.equal(recalledLabel(ago(20_000), NOW), 'recalled just now')
  assert.equal(recalledLabel(NOW + 5_000, NOW), 'recalled just now', 'a clock a little ahead is not "in the future"')
  assert.equal(recalledLabel(ago(7 * MIN), NOW), 'recalled 7 min ago')
  assert.equal(recalledLabel(ago(59 * MIN), NOW), 'recalled 59 min ago')
  assert.equal(recalledLabel(ago(60 * MIN), NOW), 'recalled 1 h ago')
  assert.equal(recalledLabel(ago(23 * H + 59 * MIN), NOW), 'recalled 23 h ago')
  assert.equal(recalledLabel(ago(1 * D), NOW), 'recalled 1 day ago')
  assert.equal(recalledLabel(ago(29 * D), NOW), 'recalled 29 days ago')
  assert.equal(recalledLabel(Date.UTC(2026, 9, 1, 12), NOW), 'last recalled 1 Oct 2026')
})

test('the turn panel says how kept cards were chosen', () => {
  assert.equal(recallFact(undefined), null)
  assert.equal(recallFact({ recalled: 0, of: 0, by: 'all' }), null)
  assert.equal(recallFact({ recalled: 1, of: 1, by: 'all' }), 'Recalled its one kept card')
  assert.equal(recallFact({ recalled: 4, of: 4, by: 'all' }), 'Recalled all 4 kept cards')
  assert.equal(recallFact({ recalled: 25, of: 31, by: 'relevance' }), 'Recalled 25 of 31 kept cards, nearest the question')
  assert.equal(recallFact({ recalled: 25, of: 31, by: 'recency' }),
    'Recalled the newest 25 of 31 kept cards (the embedder did not answer)')
})
