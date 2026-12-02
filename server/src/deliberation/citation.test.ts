import { test } from 'node:test'
import assert from 'node:assert/strict'
import { citationBody, isCitation, resultToMarkdown } from './citation.ts'
import type { ResultCard } from '../types.ts'

const card = {
  id: 'c', deliberationId: 'd', roomId: 'r', level: 'majority', createdAt: 0,
  conclusion: 'Oil whip.', why: '', commonGround: ['A band exists'], disagreement: [],
  alternatives: [], evidence: [], unknowns: [], nextSteps: [],
} as unknown as ResultCard

test('a citation names its side room, carries the whole result and is recognisable', () => {
  const body = citationBody('Bearing side room', card)
  assert.ok(body.startsWith('**Cited from the side room “Bearing side room”**\n\n'))
  assert.ok(body.endsWith(resultToMarkdown(card)))
  assert.ok(isCitation(body))
})

test('an ordinary message, even one that mentions citing, is not a citation', () => {
  assert.equal(isCitation('Cited from the side room, roughly: oil whip'), false)
  assert.equal(isCitation('What did the side room conclude?'), false)
})
