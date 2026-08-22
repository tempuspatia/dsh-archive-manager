import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

import { isOpaqueSessionId, requireSessionIds } from './contracts.js'

const PENDING_PHASES = new Set(['prepared', 'removing-files', 'files-removed'])

function requireDataDirectory(dataDirectory) {
  if (typeof dataDirectory !== 'string' || dataDirectory.length === 0) {
    throw new TypeError('A pending-deletion data directory is required.')
  }
  return dataDirectory
}

function parsePending(value) {
  const parsed = JSON.parse(value)
  if (parsed?.version === 1 && Array.isArray(parsed.sessionIds)
    && parsed.sessionIds.every((id) => typeof id === 'string')) {
    return new Map(parsed.sessionIds.map((id) => [id, { phase: 'prepared' }]))
  }
  if ((parsed?.version !== 2 && parsed?.version !== 3) || !Array.isArray(parsed.records)
    || parsed.records.some((record) => typeof record?.id !== 'string'
      || !PENDING_PHASES.has(record.phase)
      || (record.directory !== undefined && typeof record.directory !== 'string'))) {
    throw new Error('Pending deletion data is invalid.')
  }
  return new Map(parsed.records.map(({ id, phase, directory }) => [id, {
    phase,
    ...(directory === undefined ? {} : { directory }),
  }]))
}

function isSafeRelativeDirectory(directory) {
  if (typeof directory !== 'string' || directory.length === 0 || isAbsolute(directory)) return false
  const parts = directory.split(/[\\/]/)
  return parts.length === 2 && parts.every((part) =>
    part !== '.' && part !== '..' && /^[A-Za-z0-9._~-]+$/.test(part),
  )
}

function isValidRecord(id, record) {
  return isOpaqueSessionId(id) && PENDING_PHASES.has(record?.phase)
    && (record.directory === undefined || isSafeRelativeDirectory(record.directory))
}

function publicRecords(records) {
  return [...records]
    .filter(([id, record]) => isValidRecord(id, record))
    .map(([id, record]) => ({ id, ...record }))
}

export function createPendingStore({ dataDirectory }) {
  const directory = requireDataDirectory(dataDirectory)
  const file = join(directory, 'pending-deletions.json')
  let sequence = 0
  let mutation = Promise.resolve()

  async function load() {
    try {
      return parsePending(await readFile(file, 'utf8'))
    } catch (error) {
      if (error?.code === 'ENOENT') return new Map()
      throw error
    }
  }

  async function save(records) {
    const temporary = join(directory, `pending-deletions.${process.pid}.${sequence += 1}.tmp`)
    await mkdir(directory, { recursive: true })
    try {
      await writeFile(
        temporary,
        `${JSON.stringify({
          version: 3,
          records: [...records].map(([id, record]) => ({ id, ...record })),
        }, null, 2)}\n`,
        'utf8',
      )
      await rename(temporary, file)
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {})
      throw error
    }
  }

  function mutate(change) {
    const result = mutation.then(async () => {
      const records = await load()
      if (change(records)) await save(records)
    })
    mutation = result.catch(() => {})
    return result
  }

  return {
    async list() {
      await mutation
      return publicRecords(await load()).map(({ id }) => id)
    },
    async listRecords() {
      await mutation
      return publicRecords(await load())
    },
    addMany(ids) {
      const sessionIds = requireSessionIds(ids)
      return mutate((records) => {
        const size = records.size
        for (const id of sessionIds) records.set(id, records.get(id) ?? { phase: 'prepared' })
        return records.size !== size
      })
    },
    removeMany(ids) {
      const sessionIds = requireSessionIds(ids)
      return mutate((records) => {
        let changed = false
        for (const id of sessionIds) {
          if (records.delete(id)) changed = true
        }
        return changed
      })
    },
    setPhaseMany(ids, phase, directory) {
      if (!PENDING_PHASES.has(phase)) throw new TypeError('Pending deletion phase is invalid.')
      if (phase !== 'prepared' && !isSafeRelativeDirectory(directory)) {
        throw new TypeError('A safe pending-deletion directory is required.')
      }
      const sessionIds = requireSessionIds(ids)
      return mutate((records) => {
        let changed = false
        for (const id of sessionIds) {
          if (records.has(id)) {
            const next = {
              phase,
              ...(directory === undefined ? {} : { directory }),
            }
            const current = records.get(id)
            if (current.phase === next.phase && current.directory === next.directory) continue
            records.set(id, next)
            changed = true
          }
        }
        return changed
      })
    },
    discardInvalid() {
      return mutate((records) => {
        let changed = false
        for (const [id, record] of records) {
          if (!isValidRecord(id, record)) {
            records.delete(id)
            changed = true
          }
        }
        return changed
      })
    },
  }
}
