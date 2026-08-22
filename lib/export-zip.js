import { Readable } from 'node:stream'

import { Zip, ZipPassThrough, strToU8 } from 'fflate'

import { ArchiveManagerError, requireSessionIds } from './contracts.js'

export const MAX_EXPORT_SESSIONS = 200
export const MAX_EXPORT_BYTES = 2 * 1024 * 1024 * 1024

function exportError(code, message) {
  return new ArchiveManagerError(code, message)
}

function requirePersistence(persistence) {
  if (typeof persistence?.list !== 'function' || typeof persistence.inspect !== 'function') {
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

function inspectionBytes(inspection) {
  if (typeof inspection === 'string') return strToU8(inspection)
  if (inspection instanceof Uint8Array) return inspection
  if (Array.isArray(inspection?.events)) {
    return strToU8(inspection.events.map((event) => JSON.stringify(event)).join('\n')
      + (inspection.events.length > 0 ? '\n' : ''))
  }
  throw exportError('EXPORT_UNAVAILABLE', 'An archived session artifact could not be exported safely.')
}

function filename(now) {
  return `dsh-archive-manager-export-${now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}.zip`
}

/**
 * Builds a streaming ZIP without writing a temporary archive to disk.  Callers
 * must supply records already validated as current archived records.
 */
export function createExportStream(records, persistence, { now = new Date() } = {}) {
  const ids = selectedIds(records)
  const store = requirePersistence(persistence)
  let begin
  const stream = new Readable({
    read() {
      if (begin !== undefined) return
      begin = true
      void writeZip()
    },
  })

  async function writeZip() {
    let zip
    try {
      const headers = await store.list()
      const known = new Set(headers.map((header) => String(header?.id)))
      if (ids.some((id) => !known.has(id))) {
        throw exportError('SESSION_NOT_ARCHIVED', 'Every selected session must still be archived.')
      }

      zip = new Zip((error, chunk, final) => {
        if (error !== null) {
          stream.destroy(error)
          return
        }
        if (!stream.destroyed && chunk !== undefined) stream.push(Buffer.from(chunk))
        if (final && !stream.destroyed) stream.push(null)
      })
      const manifest = new ZipPassThrough('manifest.json')
      zip.add(manifest)
      manifest.push(strToU8(JSON.stringify({
        format: 'dsh-archive-manager-export',
        version: 1,
        sessionIds: ids,
      })), true)

      let total = 0
      for (const id of ids) {
        const bytes = inspectionBytes(await store.inspect(id))
        total += bytes.byteLength
        if (total > MAX_EXPORT_BYTES) {
          throw exportError('EXPORT_TOO_LARGE', 'Selected archived artifacts exceed the 2 GiB export limit.')
        }
        const artifact = new ZipPassThrough(`sessions/${id}/session.jsonl`)
        zip.add(artifact)
        artifact.push(bytes, true)
      }
      zip.end()
    } catch (error) {
      zip?.terminate()
      stream.destroy(error)
    }
  }

  return { stream, filename: filename(now) }
}
