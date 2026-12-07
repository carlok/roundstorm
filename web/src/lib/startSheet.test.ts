import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canStart, startBody } from './startSheet.ts'

const sheet = { mode: 'deliberation', rounds: 4, style: 'parallel' as const, sealedOpening: true, question: 'Why?' }

test('only an open conversation can start without a question', () => {
  assert.equal(canStart({ mode: 'deliberation', question: '  ' }), false)
  assert.equal(canStart({ mode: 'deliberation', question: 'Why?' }), true)
  assert.equal(canStart({ mode: 'open', question: '' }), true)
})

test('an open conversation is sent as turns, unsealed, with a trimmed opening line', () => {
  assert.deepEqual(startBody({ ...sheet, mode: 'open', rounds: 30, question: '  Hi.  ' }),
    { mode: 'open', rounds: 30, style: 'pingpong', sealedOpening: false, question: 'Hi.' })
})

test('other modes send what is on screen, with rounds held to their limit', () => {
  assert.deepEqual(startBody(sheet), { ...sheet })
  assert.equal(startBody({ ...sheet, rounds: 30 }).rounds, 20, '30 rounds left over from an open conversation')
  assert.equal(startBody({ ...sheet, mode: 'open', rounds: 80 }).rounds, 50)
})
