import { createReadStream } from 'node:fs'
import { mkdtemp, mkdir, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

import { Zip, ZipPassThrough, strToU8 } from 'fflate'

import { ArchiveManagerError, requireSessionIds } from './contracts.js'

export const MAX_EXPORT_SESSIONS = 200
export const MAX_EXPORT_BYTES = 2 * 1024 * 1024 * 1024
const ZIP_INPUT_CHUNK_BYTES = 64 * 1024
const MAX_OUTPUT_QUEUE_BYTES = 1024 * 1024
const DEFAULT_FILE_OPERATIONS = { mkdtemp, mkdir, open, rm }

function exportError(code, message) {
  return new ArchiveManagerError(code, message)
}

function requirePersistence(persistence) {
  if (typeof persistence?.list !== 'function' || typeof persistence.inspect !== 'function'
    || typeof persistence.locate !== 'function') {
    throw exportError('UNSUPPORTED_RUNTIME', 'This DSH runtime cannot export archived sessions safely.')
  }
  return persistence
}

function selectedIds(records) {
  if (!Array.isArray(records) || records.length === 0 || records.length > MAX_EXPORT_SESSIONS) {
    throw exportError('INVALID_SESSION_IDS', `Select between 1 and ${MAX_EXPORT_SESSIONS} archived sessions.`)
  }
  const ids = requireSessionIds(records.map((record) => record?.id), { maximum: MAX_EXPORT_SESSIONS })
  if (ids.length !== records.length) {
    throw exportError('INVALID_SESSION_IDS', 'Each archived session may be selected only once.')
  }
  return ids
}

function eventJson(event) {
  const value = JSON.stringify(event)
  if (typeof value !== 'string') {
    throw exportError('EXPORT_UNAVAILABLE', 'An archived session artifact could not be exported safely.')
  }
  return value
}

function * stringChunks(text) {
  let offset = 0
  while (offset < text.length) {
    let end = Math.min(offset + ZIP_INPUT_CHUNK_BYTES, text.length)
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1
    yield strToU8(text.slice(offset, end))
    offset = end
  }
  if (text.length === 0) yield new Uint8Array()
}

function * inspectionChunks(inspection) {
  if (typeof inspection === 'string') {
    yield * stringChunks(inspection)
    return
  }
  if (inspection instanceof Uint8Array) {
    for (let offset = 0; offset < inspection.byteLength; offset += ZIP_INPUT_CHUNK_BYTES) {
      yield inspection.subarray(offset, Math.min(offset + ZIP_INPUT_CHUNK_BYTES, inspection.byteLength))
    }
    if (inspection.byteLength === 0) yield new Uint8Array()
    return
  }
  if (Array.isArray(inspection?.events)) {
    if (inspection.events.length === 0) yield new Uint8Array()
    for (const event of inspection.events) yield * stringChunks(`${eventJson(event)}\n`)
    return
  }
  throw exportError('EXPORT_UNAVAILABLE', 'An archived session artifact could not be exported safely.')
}

function filename(now) {
  return `dsh-archive-manager-export-${now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}.zip`
}

export function addExportBytes(total, next, maximum = MAX_EXPORT_BYTES) {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(next) || total < 0 || next < 0
    || !Number.isSafeInteger(maximum) || maximum < 0 || total > maximum - next) {
    throw exportError('EXPORT_TOO_LARGE', 'Selected archived artifacts exceed the 2 GiB export limit.')
  }
  return total + next
}

function publicPreflightError(error) {
  if (error instanceof ArchiveManagerError) return error
  return exportError('EXPORT_UNAVAILABLE', 'An archived session artifact could not be exported safely.')
}

function abortError() {
  return exportError('EXPORT_ABORTED', 'The export connection closed.')
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError()
}

function abortable(signal, operation) {
  if (signal === undefined) return Promise.resolve().then(operation)
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      callback(value)
    }
    const onAbort = () => finish(reject, abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve().then(operation).then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error),
    )
  })
}

async function writeAll(file, bytes, signal) {
  let offset = 0
  while (offset < bytes.byteLength) {
    throwIfAborted(signal)
    const { bytesWritten } = await abortable(
      signal,
      () => file.write(bytes, offset, bytes.byteLength - offset),
    )
    if (bytesWritten === 0) throw new Error('Snapshot write made no progress.')
    offset += bytesWritten
  }
}

async function stageInspection(filePath, inspection, state, maximumBytes, signal, fileOperations) {
  throwIfAborted(signal)
  const file = await fileOperations.open(filePath, 'wx', 0o600)
  try {
    for (const bytes of inspectionChunks(inspection)) {
      throwIfAborted(signal)
      state.total = addExportBytes(state.total, bytes.byteLength, maximumBytes)
      await writeAll(file, bytes, signal)
    }
  } finally {
    const closing = file.close()
    if (signal?.aborted) void closing.catch(() => {})
    else await closing
  }
}

function stagedDirectory(root, onCleanup, fileOperations) {
  let directory
  let cleanupRequested = false
  let removal
  const remove = async () => {
    if (removal !== undefined) return removal
    if (directory === undefined) return
    removal = fileOperations.rm(directory, { recursive: true, force: true }).then(() => onCleanup?.())
    return removal
  }
  return {
    async create() {
      directory = await fileOperations.mkdtemp(join(root, 'dsh-archive-manager-export-'))
      if (cleanupRequested) await remove()
      return directory
    },
    async cleanup() {
      cleanupRequested = true
      await remove()
    },
  }
}

/**
 * Creates an immutable request-scoped staging snapshot before the host sends
 * HTTP headers. The caller must invoke `cleanup()` after consuming it.
 */
export async function preflightExport(records, persistence, {
  maximumBytes = MAX_EXPORT_BYTES,
  isArchived,
  temporaryDirectory = tmpdir(),
  onSnapshotDirectory,
  onSnapshotCleanup,
  signal,
  fileOperations = DEFAULT_FILE_OPERATIONS,
} = {}) {
  const ids = selectedIds(records)
  const store = requirePersistence(persistence)
  const snapshot = stagedDirectory(temporaryDirectory, onSnapshotCleanup, fileOperations)
  try {
    throwIfAborted(signal)
    if (typeof isArchived === 'function' && !(await abortable(signal, () => isArchived(ids)))) {
      throw exportError('SESSION_NOT_ARCHIVED', 'Every selected session must still be archived.')
    }
    const headers = await abortable(signal, () => store.list())
    const headerById = new Map(headers.map((header) => [String(header?.id), header]))
    if (ids.some((id) => !headerById.has(id))) {
      throw exportError('SESSION_NOT_ARCHIVED', 'Every selected session must still be archived.')
    }

    const directory = await abortable(signal, () => snapshot.create())
    throwIfAborted(signal)
    onSnapshotDirectory?.(directory)
    const state = { total: 0 }
    const items = []
    for (const id of ids) {
      const header = headerById.get(id)
      const location = await abortable(signal, () => store.locate(header))
      if (typeof location?.path !== 'string' || location.path.length === 0) {
        throw exportError('EXPORT_UNAVAILABLE', 'An archived session artifact could not be exported safely.')
      }
      const sessionDirectory = join(directory, id)
      await fileOperations.mkdir(sessionDirectory, { mode: 0o700 })
      const artifact = join(sessionDirectory, 'session.jsonl')
      const inspection = await abortable(signal, () => store.inspect(id))
      await stageInspection(artifact, inspection, state, maximumBytes, signal, fileOperations)
      items.push({ id, artifact })
    }
    return { ids, items, cleanup: () => snapshot.cleanup() }
  } catch (error) {
    await snapshot.cleanup().catch(() => {})
    throw publicPreflightError(error)
  }
}

/** A bounded bridge from fflate callbacks into Node Readable demand. */
export function createBackpressuredReadable({
  maximumQueuedBytes = MAX_OUTPUT_QUEUE_BYTES,
  highWaterMark = ZIP_INPUT_CHUNK_BYTES,
} = {}) {
  if (!Number.isSafeInteger(maximumQueuedBytes) || maximumQueuedBytes <= 0) {
    throw new TypeError('A positive output queue limit is required.')
  }
  const queue = []
  const waiters = []
  let queuedBytes = 0
  let blocked = false
  let ending = false
  let ended = false
  let failure

  const wake = () => {
    while (waiters.length > 0) waiters.shift()()
  }
  const cancel = (error, destroy) => {
    if (failure !== undefined) return
    failure = error
    queue.length = 0
    queuedBytes = 0
    wake()
    if (destroy && !stream.destroyed) stream.destroy(error)
  }
  const stream = new Readable({
    highWaterMark,
    read() {
      blocked = false
      drain()
    },
  })
  const drain = () => {
    if (stream.destroyed || blocked) return
    while (queue.length > 0) {
      const chunk = queue.shift()
      queuedBytes -= chunk.byteLength
      wake()
      if (!stream.push(chunk)) {
        blocked = true
        return
      }
    }
    if (ending && !ended) {
      ended = true
      stream.push(null)
    }
  }
  stream.once('close', () => {
    if (!ended) cancel(exportError('EXPORT_ABORTED', 'The export connection closed.'), false)
  })

  return {
    stream,
    bufferedBytes: () => queuedBytes,
    async write(value) {
      const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value)
      for (let offset = 0; offset < bytes.byteLength; offset += maximumQueuedBytes) {
        const chunk = bytes.subarray(offset, Math.min(offset + maximumQueuedBytes, bytes.byteLength))
        while (queuedBytes + chunk.byteLength > maximumQueuedBytes && failure === undefined) {
          await new Promise((resolve) => waiters.push(resolve))
        }
        if (failure !== undefined) throw failure
        queue.push(chunk)
        queuedBytes += chunk.byteLength
        drain()
      }
    },
    end() {
      ending = true
      drain()
    },
    fail(error) {
      cancel(error, true)
    },
  }
}

function createZipReadable(snapshot, { onProducerSettled } = {}) {
  const output = createBackpressuredReadable({})
  let zip
  let emitted = Promise.resolve()
  let finalResolve
  let finalReject
  let complete = false
  const final = new Promise((resolve, reject) => {
    finalResolve = resolve
    finalReject = reject
  })
  const queueChunk = (chunk) => {
    emitted = emitted.then(() => output.write(Buffer.from(chunk)))
    emitted.catch((error) => output.fail(error))
    return emitted
  }
  const pushArtifact = async (entry, bytes, isFinal) => {
    entry.push(bytes, isFinal)
    await emitted
  }
  const pushSnapshot = async (entry, artifact) => {
    const source = createReadStream(artifact, { highWaterMark: ZIP_INPUT_CHUNK_BYTES })
    let previous
    try {
      for await (const bytes of source) {
        if (previous !== undefined) await pushArtifact(entry, previous, false)
        previous = bytes
      }
      await pushArtifact(entry, previous ?? new Uint8Array(), true)
    } finally {
      source.destroy()
    }
  }
  const abort = () => {
    if (complete) return
    zip?.terminate()
    output.fail(exportError('EXPORT_ABORTED', 'The export connection closed.'))
  }
  const write = async () => {
    try {
      zip = new Zip((error, chunk, isFinal) => {
        if (error !== null) {
          finalReject(error)
          output.fail(error)
          return
        }
        if (chunk !== undefined) queueChunk(chunk)
        if (isFinal) finalResolve()
      })
      const manifest = new ZipPassThrough('manifest.json')
      zip.add(manifest)
      await pushArtifact(manifest, strToU8(JSON.stringify({
        format: 'dsh-archive-manager-export', version: 1, sessionIds: snapshot.ids,
      })), true)
      for (const item of snapshot.items) {
        const artifact = new ZipPassThrough(`sessions/${item.id}/session.jsonl`)
        zip.add(artifact)
        await pushSnapshot(artifact, item.artifact)
      }
      zip.end()
      await final
      await emitted
      complete = true
      output.end()
    } catch (error) {
      zip?.terminate()
      output.fail(publicPreflightError(error))
    } finally {
      await snapshot.cleanup().catch(() => {})
      try {
        onProducerSettled?.()
      } catch {
        // Test-only lifecycle observers must not retain the snapshot or crash the host.
      }
    }
  }
  output.stream.once('close', abort)
  void write()
  return output.stream
}

/** Builds a preflighted ZIP from a request-scoped temporary snapshot. */
export async function createExportStream(records, persistence, options = {}) {
  const snapshot = await preflightExport(records, persistence, options)
  try {
    return {
      stream: createZipReadable(snapshot, options),
      filename: filename(options.now ?? new Date()),
    }
  } catch (error) {
    await snapshot.cleanup().catch(() => {})
    throw publicPreflightError(error)
  }
}
