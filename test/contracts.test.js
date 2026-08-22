import assert from 'node:assert/strict'
import test from 'node:test'

import { requireGuard, requireSessionIds, toPublicError } from '../lib/contracts.js'

test('accepts unique opaque IDs and rejects a path-like ID', () => {
  assert.deepEqual(requireSessionIds(['a', 'a', 'b']), ['a', 'b'])
  assert.throws(() => requireSessionIds(['../x']), { code: 'INVALID_SESSION_IDS' })
})

test('requires the archive-manager mutation guard', () => {
  assert.throws(() => requireGuard({}), { code: 'MUTATION_GUARD_REQUIRED' })
  assert.doesNotThrow(() => requireGuard({ 'x-dsh-archive-manager': '1' }))
})

test('returns public error fields without a stack trace', () => {
  const error = new Error('do not expose details')
  error.code = 'INTERNAL_ERROR'
  assert.deepEqual(toPublicError(error), {
    code: 'INTERNAL_ERROR',
    message: 'do not expose details',
  })
  assert.deepEqual(toPublicError(new Error()), {
    code: 'INTERNAL_ERROR',
    message: 'Unexpected archive manager error.',
  })
})
