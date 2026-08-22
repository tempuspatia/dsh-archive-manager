import { Readable } from 'node:stream'

import { Zip, ZipPassThrough, strToU8 } from 'fflate'

import { ArchiveManagerError, requireSessionIds } from './contracts.js'

export const MAX_EXPORT_SESSIONS = 200
export const MAX_EXPORT_BYTES = 2 * 1024 * 1024 * 1024
const ZIP_INPUT_CHUNK_BYTES = 64 * 1024
const MAX_OUTPUT_QUEUE_BYTES = 1024 * 1024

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
    throw exportError(
      'INVALID_SESSION_IDS',
      `Select between 1 and ${MAX_EXPORT_SESSIONS} archived sessions.`,
    )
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

function inspectionByteLength(inspection, maximumBytes) {
  if (typeof inspection === 'string') return Buffer.byteLength(inspection, 'utf8')
  if (inspection instanceof Uint8Array) return inspection.byteLength
  if (Array.isArray(inspection?.events)) {
    let total = 0
    for (const event of inspection.events) {
      total = addExportBytes(total, Buffer.byteLength(eventJson(event), 'utf8') + 1, maximumBytes)
    }
    return total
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

/**
 * Resolves all selected artifacts before the host commits response headers.
 * Inspection bytes are counted then discarded; nothing is retained for the
 * later ZIP pass.
 */
export async function preflightExport(records, persistence, {
  maximumBytes = MAX_EXPORT_BYTES,
  isArchived,
} = {}) {
  const ids = selectedIds(records)
  const store = requirePersistence(persistence)
  try {
    if (typeof isArchived === 'function' && !(await isArchived(ids))) {
      throw exportError('SESSION_NOT_ARCHIVED', 'Every selected session must still be archived.')
    }

    const headers = await store.list()
    const headerById = new Map(headers.map((header) => [String(header?.id), header]))
    if (ids.some((id) => !headerById.has(id))) {
      throw exportError('SESSION_NOT_ARCHIVED', 'Every selected session must still be archived.')
    }

    let total = 0
    for (const id of ids) {
      const header = headerById.get(id)
      const location = await store.locate(header)
      if (typeof location?.path !== 'string' || location.path.length === 0) {
        throw exportError('EXPORT_UNAVAILABLE', 'An archived session artifact could not be exported safely.')
      }
      total = addExportBytes(total, inspectionByteLength(await store.inspect(id), maximumBytes), maximumBytes)
    }
    return { ids, store }
  } catch (error) {
    throw publicPreflightError(error)
  }
}

/**
 * A bounded Readable bridge. Producers wait once its small userland queue is
 * full, while Node's own high-water mark bounds the bytes already handed to a
 * consumer that temporarily stops reading.
 */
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
    while (waiters.length > 0 && queuedBytes < maximumQueuedBytes) waiters.shift()()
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
  const waitForSpace = () => new Promise((resolve, reject) => {
    if (failure) {
      reject(failure)
      return
    }
    if (stream.destroyed) {
      reject(exportError('EXPORT_ABORTED', 'The export connection closed.'))
      return
    }
    waiters.push(resolve)
  })

  return {
    stream,
    bufferedBytes: () => queuedBytes,
    async write(value) {
      const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value)
      for (let offset = 0; offset < bytes.byteLength; offset += maximumQueuedBytes) {
        const chunk = bytes.subarray(offset, Math.min(offset + maximumQueuedBytes, bytes.byteLength))
        while (queuedBytes + chunk.byteLength > maximumQueuedBytes) await waitForSpace()
        if (failure) throw failure
        if (stream.destroyed) throw exportError('EXPORT_ABORTED', 'The export connection closed.')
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
      if (failure) return
      failure = error
      queue.length = 0
      queuedBytes = 0
      while (waiters.length > 0) waiters.shift()()
      stream.destroy(error)
    },
  }
}

async function createZipReadable(ids, store) {
  const output = createBackpressuredReadable({})
  let zip
  let emit = Promise.resolve()
  let finalResolve
  let finalReject
  const final = new Promise((resolve, reject) => {
    finalResolve = resolve
    finalReject = reject
  })
  const queueChunk = (chunk) => {
    emit = emit.then(() => output.write(Buffer.from(chunk)))
    emit.catch((error) => output.fail(error))
    return emit
  }
  const pushArtifact = async (entry, bytes, final) => {
    if (bytes.byteLength === 0) {
      entry.push(bytes, final)
      await emit
      return
    }
    for (let offset = 0; offset < bytes.byteLength; offset += ZIP_INPUT_CHUNK_BYTES) {
      const end = Math.min(offset + ZIP_INPUT_CHUNK_BYTES, bytes.byteLength)
      entry.push(bytes.subarray(offset, end), final && end === bytes.byteLength)
      await emit
    }
  }
  const pushText = async (entry, text, final) => {
    if (text.length === 0) return pushArtifact(entry, new Uint8Array(), final)
    let offset = 0
    while (offset < text.length) {
      let end = Math.min(offset + ZIP_INPUT_CHUNK_BYTES, text.length)
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1
      await pushArtifact(entry, strToU8(text.slice(offset, end)), final && end === text.length)
      offset = end
    }
  }
  const pushInspection = async (entry, inspection) => {
    if (typeof inspection === 'string') return pushText(entry, inspection, true)
    if (inspection instanceof Uint8Array) return pushArtifact(entry, inspection, true)
    if (!Array.isArray(inspection?.events)) {
      throw exportError('EXPORT_UNAVAILABLE', 'An archived session artifact could not be exported safely.')
    }
    if (inspection.events.length === 0) return pushArtifact(entry, new Uint8Array(), true)
    for (let index = 0; index < inspection.events.length; index += 1) {
      await pushText(entry, `${eventJson(inspection.events[index])}\n`, index === inspection.events.length - 1)
    }
  }

  const write = async () => {
    try {
      zip = new Zip((error, chunk, complete) => {
        if (error !== null) {
          finalReject(error)
          output.fail(error)
          return
        }
        if (chunk !== undefined) queueChunk(chunk)
        if (complete) finalResolve()
      })
      const manifest = new ZipPassThrough('manifest.json')
      zip.add(manifest)
      await pushArtifact(manifest, strToU8(JSON.stringify({
        format: 'dsh-archive-manager-export',
        version: 1,
        sessionIds: ids,
      })), true)

      for (const id of ids) {
        const artifact = new ZipPassThrough(`sessions/${id}/session.jsonl`)
        zip.add(artifact)
        await pushInspection(artifact, await store.inspect(id))
      }
      zip.end()
      await final
      await emit
      output.end()
    } catch (error) {
      zip?.terminate()
      output.fail(publicPreflightError(error))
    }
  }
  output.stream.once('error', () => zip?.terminate())
  void write()
  return output.stream
}

/**
 * Builds a preflighted streaming ZIP without writing a temporary archive to
 * disk. Callers may provide `isArchived` for a final registry membership
 * recheck immediately before response headers are committed.
 */
export async function createExportStream(records, persistence, options = {}) {
  const { ids, store } = await preflightExport(records, persistence, options)
  return { stream: await createZipReadable(ids, store), filename: filename(options.now ?? new Date()) }
}
