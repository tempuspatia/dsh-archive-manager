import assert from 'node:assert/strict'
import test from 'node:test'

import { strFromU8, unzipSync } from 'fflate'

import { createExportStream } from '../lib/export-zip.js'

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function fakePersistence() {
  return {
    async list() {
      return [{ id: 'a', title: 'Old work' }]
    },
    async inspect(id) {
      assert.equal(id, 'a')
      return '{"type":"session"}\n'
    },
  }
}

test('exports only selected artifacts with a manifest', async () => {
  const { stream, filename } = createExportStream([{ id: 'a', title: 'Old work' }], fakePersistence())
  const entries = unzipSync(await collect(stream))

  assert.match(filename, /^dsh-archive-manager-export-\d{8}T\d{6}Z\.zip$/)
  assert.deepEqual(JSON.parse(strFromU8(entries['manifest.json'])), {
    format: 'dsh-archive-manager-export',
    version: 1,
    sessionIds: ['a'],
  })
  assert.equal(strFromU8(entries['sessions/a/session.jsonl']), '{"type":"session"}\n')
})
