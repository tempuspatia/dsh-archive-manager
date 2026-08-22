import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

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
    { version: 1, sessionIds: ['b', 'a'] },
  )

  await pending.removeMany(['b'])
  assert.deepEqual(await pending.list(), ['a'])
})
