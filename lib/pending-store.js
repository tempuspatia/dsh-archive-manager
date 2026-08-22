import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

function requireDataDirectory(dataDirectory) {
  if (typeof dataDirectory !== 'string' || dataDirectory.length === 0) {
    throw new TypeError('A pending-deletion data directory is required.')
  }
  return dataDirectory
}

function parsePending(value) {
  const parsed = JSON.parse(value)
  if (parsed?.version !== 1 || !Array.isArray(parsed.sessionIds)
    || parsed.sessionIds.some((id) => typeof id !== 'string')) {
    throw new Error('Pending deletion data is invalid.')
  }
  return new Set(parsed.sessionIds)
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
      if (error?.code === 'ENOENT') return new Set()
      throw error
    }
  }

  async function save(sessionIds) {
    const temporary = join(directory, `pending-deletions.${process.pid}.${sequence += 1}.tmp`)
    await mkdir(directory, { recursive: true })
    try {
      await writeFile(
        temporary,
        `${JSON.stringify({ version: 1, sessionIds: [...sessionIds] }, null, 2)}\n`,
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
      const sessionIds = await load()
      if (change(sessionIds)) await save(sessionIds)
    })
    mutation = result.catch(() => {})
    return result
  }

  return {
    async list() {
      await mutation
      return [...await load()]
    },
    addMany(ids) {
      return mutate((sessionIds) => {
        const size = sessionIds.size
        for (const id of ids) sessionIds.add(String(id))
        return sessionIds.size !== size
      })
    },
    removeMany(ids) {
      return mutate((sessionIds) => {
        let changed = false
        for (const id of ids) {
          if (sessionIds.delete(String(id))) changed = true
        }
        return changed
      })
    },
  }
}
