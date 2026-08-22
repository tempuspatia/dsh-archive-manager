import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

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
    return new Map(parsed.sessionIds.map((id) => [id, 'prepared']))
  }
  if (parsed?.version !== 2 || !Array.isArray(parsed.records)
    || parsed.records.some((record) => typeof record?.id !== 'string'
      || !PENDING_PHASES.has(record.phase))) {
    throw new Error('Pending deletion data is invalid.')
  }
  return new Map(parsed.records.map(({ id, phase }) => [id, phase]))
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
          version: 2,
          records: [...records].map(([id, phase]) => ({ id, phase })),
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
      return [...(await load()).keys()]
    },
    async listRecords() {
      await mutation
      return [...await load()].map(([id, phase]) => ({ id, phase }))
    },
    addMany(ids) {
      return mutate((records) => {
        const size = records.size
        for (const id of ids) records.set(String(id), records.get(String(id)) ?? 'prepared')
        return records.size !== size
      })
    },
    removeMany(ids) {
      return mutate((records) => {
        let changed = false
        for (const id of ids) {
          if (records.delete(String(id))) changed = true
        }
        return changed
      })
    },
    setPhaseMany(ids, phase) {
      if (!PENDING_PHASES.has(phase)) throw new TypeError('Pending deletion phase is invalid.')
      return mutate((records) => {
        let changed = false
        for (const id of ids) {
          const key = String(id)
          if (records.has(key) && records.get(key) !== phase) {
            records.set(key, phase)
            changed = true
          }
        }
        return changed
      })
    },
  }
}
