import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ArchiveManagerError,
  requireGuard,
  requireSessionIds,
  toPublicError,
} from '../lib/contracts.js'

test('accepts unique opaque IDs and rejects a path-like ID', () => {
  assert.deepEqual(requireSessionIds(['a', 'a', 'b']), ['a', 'b'])
  assert.throws(() => requireSessionIds(['../x']), { code: 'INVALID_SESSION_IDS' })
})

test('requires the archive-manager mutation guard', () => {
  assert.throws(() => requireGuard({}), { code: 'MUTATION_GUARD_REQUIRED' })
  assert.doesNotThrow(() => requireGuard({ 'x-dsh-archive-manager': '1' }))
})

test('returns public error fields without a stack trace', () => {
  const error = new ArchiveManagerError('INVALID_SESSION_IDS', 'do not expose details')
  assert.deepEqual(toPublicError(error), {
    code: 'INVALID_SESSION_IDS',
    message: 'Each session ID must be an opaque identifier.',
  })
})

test('does not expose unknown error paths or content markers', () => {
  const error = new Error(
    'failed reading /Users/example/archive/sessions/secret.json CONTENT-MARKER',
  )
  assert.deepEqual(toPublicError(error), {
    code: 'INTERNAL_ERROR',
    message: 'Unexpected archive manager error.',
  })
})

test('maps an export size failure without exposing artifact details', () => {
  assert.deepEqual(
    toPublicError(new ArchiveManagerError('EXPORT_TOO_LARGE', '/private/session.json is too large')),
    {
      code: 'EXPORT_TOO_LARGE',
      message: 'Selected archived artifacts exceed the 2 GiB export limit.',
    },
  )
})
