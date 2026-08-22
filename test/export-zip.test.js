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
  artifacts = { a: '{"type":"session"}\n' },
  inspectError,
  locateError,
} = {}) {
  return {
    async list() {
      return ids.map((id) => ({ id, title: 'Old work' }))
    },
    async locate(header) {
      if (locateError) throw locateError
      return { path: `/managed/${header.id}/session.json` }
    },
    async inspect(id) {
      if (inspectError) throw inspectError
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
  assert.equal(strFromU8(entries['sessions/a/session.jsonl']), '{"type":"session"}\n')
})

test('rejects more than 200 selected IDs before inspecting artifacts', async () => {
  let inspected = 0
  const persistence = fakePersistence({ ids: Array.from({ length: 201 }, (_, index) => `s${index}`) })
  persistence.inspect = async () => { inspected += 1 }

  await assert.rejects(
    createExportStream(Array.from({ length: 201 }, (_, index) => ({ id: `s${index}`, archived: true })), persistence),
    { code: 'INVALID_SESSION_IDS' },
  )
  assert.equal(inspected, 0)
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

test('preflights inspection and location failures as typed public-safe errors', async () => {
  await assert.rejects(
    createExportStream([{ id: 'a', archived: true }], fakePersistence({ inspectError: new Error('/secret/log') })),
    { code: 'EXPORT_UNAVAILABLE' },
  )
  await assert.rejects(
    createExportStream([{ id: 'a', archived: true }], fakePersistence({ locateError: new Error('/secret/log') })),
    { code: 'EXPORT_UNAVAILABLE' },
  )
})

test('enforces the exact 2 GiB boundary and aggregate preflight cap', async () => {
  assert.equal(addExportBytes(MAX_EXPORT_BYTES - 1, 1), MAX_EXPORT_BYTES)
  assert.throws(
    () => addExportBytes(MAX_EXPORT_BYTES, 1),
    { code: 'EXPORT_TOO_LARGE' },
  )
  const snapshot = await preflightExport(
    [{ id: 'a', archived: true }],
    fakePersistence({ artifacts: { a: '12345' } }),
    { maximumBytes: 5 },
  )
  await snapshot.cleanup()
  await assert.rejects(preflightExport(
    [{ id: 'a', archived: true }],
    fakePersistence({ artifacts: { a: '123456' } }),
    { maximumBytes: 5 },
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
  let inspected = 0
  let snapshotDirectory
  const persistence = fakePersistence({ artifacts: { a: 'before-change\n' } })
  persistence.inspect = async () => {
    inspected += 1
    if (inspected === 1) return 'before-change\n'
    throw new Error('second inspection must not happen')
  }

  const { stream } = await createExportStream([{ id: 'a', archived: true }], persistence, {
    temporaryDirectory: root,
    onSnapshotDirectory: (directory) => { snapshotDirectory = directory },
  })
  const entries = unzipSync(await collect(stream))

  assert.equal(inspected, 1)
  assert.equal(strFromU8(entries['sessions/a/session.jsonl']), 'before-change\n')
  await waitForMissing(snapshotDirectory)
})

test('removes a partially staged snapshot when preflight inspection fails', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-export-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let snapshotDirectory

  await assert.rejects(createExportStream(
    [{ id: 'a', archived: true }],
    fakePersistence({ inspectError: new Error('temporary source failure') }),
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
    fakePersistence({ artifacts: { a: 'x'.repeat(2 * 1024 * 1024) } }),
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
