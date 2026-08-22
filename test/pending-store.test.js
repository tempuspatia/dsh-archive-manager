import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ArchiveManagerError } from '../lib/contracts.js'

test('persists deduplicated pending session IDs through atomic replacements', async (t) => {
  const module = await import('../lib/pending-store.js').catch(() => undefined)
  assert.equal(typeof module?.createPendingStore, 'function')

  const dataDirectory = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-pending-'))
  t.after(() => rm(dataDirectory, { recursive: true, force: true }))
  const pending = module.createPendingStore({ dataDirectory })

  await pending.addMany(['b', 'a', 'b'])
  assert.deepEqual(await pending.list(), ['b', 'a'])
  assert.deepEqual(
    JSON.parse(await readFile(join(dataDirectory, 'pending-deletions.json'), 'utf8')),
    { version: 2, records: [{ id: 'b', phase: 'prepared' }, { id: 'a', phase: 'prepared' }] },
  )

  await pending.removeMany(['b'])
  assert.deepEqual(await pending.list(), ['a'])
})

test('persists a deletion phase separately from pending membership', async (t) => {
  const { createPendingStore } = await import('../lib/pending-store.js')
  const dataDirectory = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-pending-'))
  t.after(() => rm(dataDirectory, { recursive: true, force: true }))
  const pending = createPendingStore({ dataDirectory })

  await pending.addMany(['a'])
  await pending.setPhaseMany(['a'], 'removing-files')

  assert.deepEqual(await pending.listRecords(), [{ id: 'a', phase: 'removing-files' }])
})

test('rejects a traversal ID at a pending-record write boundary', async (t) => {
  const { createPendingStore } = await import('../lib/pending-store.js')
  const dataDirectory = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-pending-'))
  t.after(() => rm(dataDirectory, { recursive: true, force: true }))
  const pending = createPendingStore({ dataDirectory })

  assert.throws(
    () => pending.addMany(['../victim']),
    (error) => error instanceof ArchiveManagerError && error.code === 'INVALID_SESSION_IDS',
  )
  assert.deepEqual(await pending.list(), [])
})

test('discards an invalid legacy pending record without returning it to callers', async (t) => {
  const { createPendingStore } = await import('../lib/pending-store.js')
  const dataDirectory = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-pending-'))
  t.after(() => rm(dataDirectory, { recursive: true, force: true }))
  await writeFile(
    join(dataDirectory, 'pending-deletions.json'),
    JSON.stringify({ version: 1, sessionIds: ['../victim'] }),
  )
  const pending = createPendingStore({ dataDirectory })

  assert.deepEqual(await pending.listRecords(), [])
  await pending.discardInvalid()
  assert.deepEqual(
    JSON.parse(await readFile(join(dataDirectory, 'pending-deletions.json'), 'utf8')),
    { version: 2, records: [] },
  )
})
