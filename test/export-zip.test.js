import assert from 'node:assert/strict'
import * as fsPromises from 'node:fs/promises'
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { strFromU8, unzipSync } from 'fflate'

import {
  MAX_EXPORT_BYTES,
  addExportBytes,
  createBackpressuredReadable,
  createExportStream,
  preflightExport,
} from '../lib/export-zip.js'

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

async function waitForMissing(path) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await access(path)
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    await new Promise((resolve) => setImmediate(resolve))
  }
  await access(path)
}

function deferred() {
  let resolve
  const promise = new Promise((settle) => { resolve = settle })
  return { promise, resolve }
}

async function within(promise, message) {
  let timeout
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(message)), 100) }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

function fakePersistence({
  ids = ['a'],
  artifacts = {
    a: {
      meta: { id: 'a', version: 1, createdAt: 1, delegationDepth: 0 },
      filename: 'session.jsonl',
      content: '{"type":"session","version":1,"id":"a","createdAt":1,"delegationDepth":0}\n{"type":"turn/start","seq":0}\n',
    },
  },
  readRawError,
  supportsRawArtifacts = true,
} = {}) {
  return {
    supportsRawArtifacts,
    async list() {
      return ids.map((id) => ({ id, title: 'Old work' }))
    },
    async readRaw(id) {
      if (readRawError) throw readRawError
      return artifacts[id]
    },
  }
}

test('exports only selected artifacts with a manifest', async () => {
  const { stream, filename } = await createExportStream(
    [{ id: 'a', title: 'Old work', archived: true }],
    fakePersistence(),
  )
  const entries = unzipSync(await collect(stream))

  assert.match(filename, /^dsh-archive-manager-export-\d{8}T\d{6}Z\.zip$/)
  assert.deepEqual(JSON.parse(strFromU8(entries['manifest.json'])), {
    format: 'dsh-archive-manager-export',
    version: 1,
    sessionIds: ['a'],
  })
  const raw = strFromU8(entries['sessions/a/session.jsonl'])
  assert.equal(raw, '{"type":"session","version":1,"id":"a","createdAt":1,"delegationDepth":0}\n{"type":"turn/start","seq":0}\n')
  assert.deepEqual(JSON.parse(raw.split('\n')[0]), {
    type: 'session',
    version: 1,
    id: 'a',
    createdAt: 1,
    delegationDepth: 0,
  })
})

test('rejects more than 200 selected IDs before reading raw artifacts', async () => {
  let rawReads = 0
  const persistence = fakePersistence({ ids: Array.from({ length: 201 }, (_, index) => `s${index}`) })
  persistence.readRaw = async () => { rawReads += 1 }

  await assert.rejects(
    createExportStream(Array.from({ length: 201 }, (_, index) => ({ id: `s${index}`, archived: true })), persistence),
    { code: 'INVALID_SESSION_IDS' },
  )
  assert.equal(rawReads, 0)
})

test('rejects path-like selected IDs before persistence access', async () => {
  let listed = 0
  const persistence = fakePersistence()
  persistence.list = async () => { listed += 1; return [] }

  await assert.rejects(
    createExportStream([{ id: '../victim', archived: true }], persistence),
    { code: 'INVALID_SESSION_IDS' },
  )
  assert.equal(listed, 0)
})

test('preflights stale artifacts before returning an export stream', async () => {
  await assert.rejects(
    createExportStream([{ id: 'a', archived: true }], fakePersistence({ ids: [] })),
    { code: 'SESSION_NOT_ARCHIVED' },
  )
})

test('requires the rc.8 raw-artifact capability and maps raw read failures safely', async () => {
  await assert.rejects(
    createExportStream([{ id: 'a', archived: true }], fakePersistence({ supportsRawArtifacts: false })),
    { code: 'UNSUPPORTED_RUNTIME' },
  )
  await assert.rejects(
    createExportStream([{ id: 'a', archived: true }], fakePersistence({ readRawError: new Error('/secret/log') })),
    { code: 'EXPORT_UNAVAILABLE' },
  )
})

test('rejects a raw artifact that does not contain its DSH session header', async () => {
  await assert.rejects(createExportStream(
    [{ id: 'a', archived: true }],
    fakePersistence({ artifacts: {
      a: { meta: { id: 'a' }, filename: 'session.jsonl', content: '{"type":"turn/start","seq":0}\n' },
    } }),
  ), { code: 'EXPORT_UNAVAILABLE' })
})

test('enforces the exact 2 GiB boundary and aggregate preflight cap', async () => {
  assert.equal(addExportBytes(MAX_EXPORT_BYTES - 1, 1), MAX_EXPORT_BYTES)
  assert.throws(
    () => addExportBytes(MAX_EXPORT_BYTES, 1),
    { code: 'EXPORT_TOO_LARGE' },
  )
  const content = '{"type":"session","id":"a"}\n'
  const snapshot = await preflightExport(
    [{ id: 'a', archived: true }],
    fakePersistence({ artifacts: { a: { meta: { id: 'a' }, filename: 'session.jsonl', content } } }),
    { maximumBytes: Buffer.byteLength(content) },
  )
  await snapshot.cleanup()
  await assert.rejects(preflightExport(
    [{ id: 'a', archived: true }],
    fakePersistence({ artifacts: { a: { meta: { id: 'a' }, filename: 'session.jsonl', content: `${content}x` } } }),
    { maximumBytes: Buffer.byteLength(content) },
  ), { code: 'EXPORT_TOO_LARGE' })
})

test('bounds ZIP output until consumer demand resumes', async () => {
  const output = createBackpressuredReadable({ maximumQueuedBytes: 2, highWaterMark: 1 })
  await output.write(Buffer.from('aa'))
  await output.write(Buffer.from('bb'))
  let thirdSettled = false
  const third = output.write(Buffer.from('cc')).then(() => { thirdSettled = true })

  await Promise.resolve()
  assert.equal(thirdSettled, false)
  assert.ok(output.bufferedBytes() <= 2)
  assert.equal(output.stream.read().toString(), 'aabb')
  await third
  assert.ok(output.bufferedBytes() <= 2)
  output.end()
  assert.equal((await collect(output.stream)).toString(), 'cc')
})

test('exports immutable staged bytes when persistence changes after preflight', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-export-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let rawReads = 0
  let snapshotDirectory
  const content = '{"type":"session","version":1,"id":"a","createdAt":1,"delegationDepth":0}\nbefore-change\n'
  const persistence = fakePersistence()
  persistence.readRaw = async () => {
    rawReads += 1
    if (rawReads === 1) return {
      meta: { id: 'a', version: 1, createdAt: 1, delegationDepth: 0 },
      filename: 'session.jsonl',
      content,
    }
    throw new Error('second raw read must not happen')
  }

  const { stream } = await createExportStream([{ id: 'a', archived: true }], persistence, {
    temporaryDirectory: root,
    onSnapshotDirectory: (directory) => { snapshotDirectory = directory },
  })
  const entries = unzipSync(await collect(stream))

  assert.equal(rawReads, 1)
  assert.equal(strFromU8(entries['sessions/a/session.jsonl']), content)
  await waitForMissing(snapshotDirectory)
})

test('removes a partially staged snapshot when a raw artifact read fails', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-export-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let snapshotDirectory

  await assert.rejects(createExportStream(
    [{ id: 'a', archived: true }],
    fakePersistence({ readRawError: new Error('temporary source failure') }),
    { temporaryDirectory: root, onSnapshotDirectory: (directory) => { snapshotDirectory = directory } },
  ), { code: 'EXPORT_UNAVAILABLE' })

  await waitForMissing(snapshotDirectory)
})

test('cancelling a stalled export wakes producer work and removes its snapshot', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-export-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let snapshotDirectory
  let producerSettled
  const settled = new Promise((resolve) => { producerSettled = resolve })
  const { stream } = await createExportStream(
    [{ id: 'a', archived: true }],
    fakePersistence({ artifacts: {
      a: {
        meta: { id: 'a' },
        filename: 'session.jsonl',
        content: `{"type":"session","id":"a"}\n${'x'.repeat(2 * 1024 * 1024)}`,
      },
    } }),
    {
      temporaryDirectory: root,
      onSnapshotDirectory: (directory) => { snapshotDirectory = directory },
      onProducerSettled: producerSettled,
    },
  )

  await new Promise((resolve) => setImmediate(resolve))
  stream.destroy()
  await settled
  await waitForMissing(snapshotDirectory)
})

test('retries snapshot cleanup before completing a successful export', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-export-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let cleanupAttempts = 0
  let snapshotDirectory
  const { stream } = await createExportStream(
    [{ id: 'a', archived: true }],
    fakePersistence(),
    {
      temporaryDirectory: root,
      onSnapshotDirectory: (directory) => { snapshotDirectory = directory },
      fileOperations: {
        ...fsPromises,
        async rm(path, options) {
          cleanupAttempts += 1
          if (cleanupAttempts === 1) throw new Error('temporary cleanup failure')
          return fsPromises.rm(path, options)
        },
      },
    },
  )

  await collect(stream)

  assert.equal(cleanupAttempts, 2)
  await assert.rejects(access(snapshotDirectory), { code: 'ENOENT' })
})

test('fails the export observably when snapshot cleanup cannot succeed', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-export-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let cleanupAttempts = 0
  const { stream } = await createExportStream(
    [{ id: 'a', archived: true }],
    fakePersistence(),
    {
      temporaryDirectory: root,
      fileOperations: {
        ...fsPromises,
        async rm() {
          cleanupAttempts += 1
          throw new Error('/private/snapshot cleanup failed')
        },
      },
    },
  )

  await assert.rejects(collect(stream), { code: 'EXPORT_CLEANUP_FAILED' })
  assert.equal(cleanupAttempts, 3)
})

test('cancelling delayed snapshot creation removes the directory created after cancellation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-export-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const lateDirectory = join(root, 'late-snapshot')
  const creationStarted = deferred()
  const allowCreation = deferred()
  const creationFinished = deferred()
  const allowCreationReturn = deferred()
  const cleanupFinished = deferred()
  const controller = new AbortController()
  const pending = preflightExport(
    [{ id: 'a', archived: true }],
    fakePersistence(),
    {
      temporaryDirectory: root,
      signal: controller.signal,
      fileOperations: {
        ...fsPromises,
        async mkdtemp() {
          creationStarted.resolve()
          await allowCreation.promise
          await mkdir(lateDirectory)
          creationFinished.resolve()
          await allowCreationReturn.promise
          return lateDirectory
        },
        async rm(path, options) {
          await fsPromises.rm(path, options)
          cleanupFinished.resolve()
        },
      },
    },
  )

  await within(creationStarted.promise, 'snapshot creation did not start')
  controller.abort()
  await assert.rejects(within(pending, 'cancelled preflight did not settle'), { code: 'EXPORT_ABORTED' })
  allowCreation.resolve()
  try {
    await within(creationFinished.promise, 'late snapshot directory was not created')
    await access(lateDirectory)
  } finally {
    allowCreationReturn.resolve()
  }

  await within(cleanupFinished.promise, 'late snapshot directory was not cleaned')
  await assert.rejects(access(lateDirectory), { code: 'ENOENT' })
})

test('aborting while a snapshot write is pending settles preflight and removes staging', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-export-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const writeStarted = deferred()
  const releaseWrite = deferred()
  const closeFinished = deferred()
  const controller = new AbortController()
  let snapshotDirectory
  const pending = preflightExport(
    [{ id: 'a', archived: true }],
    fakePersistence(),
    {
      temporaryDirectory: root,
      signal: controller.signal,
      onSnapshotDirectory: (directory) => { snapshotDirectory = directory },
      fileOperations: {
        ...fsPromises,
        async open() {
          return {
            async write(_bytes, _offset, length) {
              writeStarted.resolve()
              await releaseWrite.promise
              return { bytesWritten: length }
            },
            async close() {
              await releaseWrite.promise
              closeFinished.resolve()
            },
          }
        },
      },
    },
  )

  await within(writeStarted.promise, 'snapshot write did not start')
  controller.abort()
  await assert.rejects(within(pending, 'cancelled snapshot write did not settle'), { code: 'EXPORT_ABORTED' })
  await waitForMissing(snapshotDirectory)
  releaseWrite.resolve()
  await within(closeFinished.promise, 'cancelled snapshot file did not close')
})
