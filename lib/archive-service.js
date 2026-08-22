import { lstat, realpath, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

import { ArchiveManagerError, isOpaqueSessionId, requireSessionIds } from './contracts.js'

function requireRegistry(runtime) {
  const registry = runtime?.workspaceRegistry ?? runtime?.workspace
  if (registry?.state === undefined || typeof registry.setState !== 'function') {
    throw new ArchiveManagerError(
      'UNSUPPORTED_RUNTIME',
      'This DSH runtime cannot update archived sessions safely.',
    )
  }
  return registry
}

function requirePersistence(runtime) {
  const persistence = runtime?.sessionPersistence
  if (typeof persistence?.list !== 'function' || typeof persistence.locate !== 'function') {
    throw new ArchiveManagerError(
      'UNSUPPORTED_RUNTIME',
      'This DSH runtime cannot resolve archived session metadata safely.',
    )
  }
  return persistence
}

function isContained(root, path) {
  const pathFromRoot = relative(root, path)
  return pathFromRoot !== '..' && !pathFromRoot.startsWith(`..${sep}`)
    && !isAbsolute(pathFromRoot)
}

function encodePersistenceSegment(raw) {
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let encoded = ''
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index)
    const character = String.fromCharCode(code)
    encoded += character !== '~' && /^[A-Za-z0-9._-]$/.test(character)
      ? character
      : `~${code.toString(16).toUpperCase().padStart(4, '0')}`
  }
  return encoded
}

function isProjectKey(value) {
  if (value === '_no-cwd') return true
  return value.length >= 5 && value.length <= 255 && value.startsWith('--')
    && value.endsWith('--') && /^[A-Za-z0-9._~-]+$/.test(value.slice(2, -2))
}

function persistenceProjectKey(cwd) {
  if (cwd === undefined) return '_no-cwd'
  if (typeof cwd !== 'string' || cwd.length === 0) return undefined
  let readable = ''
  let separatorRun = false
  for (let index = 0; index < cwd.length; index += 1) {
    const code = cwd.charCodeAt(index)
    const character = String.fromCharCode(code)
    if (character === '/' || character === '\\' || character === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (character !== '~' && /^[A-Za-z0-9._-]$/.test(character)) {
      readable += character
      separatorRun = false
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

function rc8DirectoryParts(value, id, expectedProjectKey) {
  if (typeof value !== 'string' || value.length === 0 || isAbsolute(value)) return undefined
  const parts = value.split(/[\\/]/)
  if (parts.length !== 2 || !isProjectKey(parts[0])
    || (expectedProjectKey !== undefined && parts[0] !== expectedProjectKey)
    || parts[1] !== encodePersistenceSegment(id)) return undefined
  return parts
}

export class ArchiveService {
  #mutation = Promise.resolve()

  constructor(runtime, pendingStore) {
    this.runtime = runtime
    this.registry = requireRegistry(runtime)
    this.persistence = requirePersistence(runtime)
    this.pendingStore = pendingStore
  }

  async list() {
    const ids = this.#archivedIds()
    const pendingIds = new Set((await this.pendingStore.list()).map(String))
    const headers = await this.persistence.list()
    const headerById = new Map(headers.map((header) => [String(header.id), header]))
    const sessions = []
    for (const id of ids) {
      if (pendingIds.has(id)) continue
      const header = headerById.get(id)
      const title = await this.#title(id, header)
      sessions.push(this.#projectArchived(id, header, title))
    }
    return {
      sessions,
    }
  }

  unarchive(value) {
    const ids = requireSessionIds(value)
    const run = this.#mutation.then(async () => {
      const state = this.registry.state
      const archivedIds = this.#archivedIds(state)
      const selected = new Set(ids)
      if (ids.some((id) => !archivedIds.includes(id))) {
        throw new ArchiveManagerError(
          'SESSION_NOT_ARCHIVED',
          'Every selected session must still be archived.',
        )
      }

      await this.pendingStore.removeMany(ids)
      await this.registry.setState({
        ...state,
        archivedSessionIds: archivedIds.filter((id) => !selected.has(id)),
      })
    })
    this.#mutation = run.catch(() => {})
    return run
  }

  delete(value) {
    const ids = requireSessionIds(value)
    const run = this.#mutation.then(async () => {
      const result = { succeeded: [], pending: [], failed: [] }
      for (const id of ids) {
        const outcome = await this.#deleteOne(id)
        if (outcome === 'succeeded') result.succeeded.push(id)
        else if (outcome === 'pending') result.pending.push(id)
        else result.failed.push(outcome)
      }
      return result
    })
    this.#mutation = run.catch(() => {})
    return run
  }

  sweepPending() {
    const run = this.#mutation.then(async () => {
      const pendingRecords = await this.#pendingRecords()
      for (const record of pendingRecords) {
        const { id } = record
        if (!this.#archivedIds().includes(id)) {
          await this.pendingStore.removeMany([id])
          continue
        }
        await this.#deleteOne(id, record)
      }
    })
    this.#mutation = run.catch(() => {})
    return run
  }

  async #deleteOne(id, pendingRecord) {
    try {
      if (!this.#archivedIds().includes(id)) {
        return this.#failure(id, 'SESSION_NOT_ARCHIVED', 'The selected session is no longer archived.')
      }

      if (!(await this.#markPending(id))) {
        return this.#failure(id, 'PENDING_STORE_UNAVAILABLE', 'Deletion could not be deferred safely.')
      }
      if (await this.#canFinishRemovedFiles(id, pendingRecord)) {
        return this.#finishRemovedFiles(id)
      }

      if (!(await this.#disposeResident(id))) return 'pending'

      let header
      try {
        const headers = await this.persistence.list()
        header = headers.find((candidate) => String(candidate?.id) === id)
      } catch {
        return 'pending'
      }
      if (header === undefined) return 'pending'

      let location
      try {
        location = await this.persistence.locate(header)
      } catch {
        return 'pending'
      }
      const sessionDirectory = await this.#sessionDirectory(id, header, location)
      if (sessionDirectory === undefined) return 'pending'

      if (!this.#archivedIds().includes(id)) {
        await this.pendingStore.removeMany([id])
        return this.#failure(id, 'SESSION_NOT_ARCHIVED', 'The selected session is no longer archived.')
      }

      if (!(await this.#setPhase(id, 'removing-files', sessionDirectory.relativeDirectory))) {
        return 'pending'
      }
      if (!this.#archivedIds().includes(id)) {
        await this.pendingStore.removeMany([id])
        return this.#failure(id, 'SESSION_NOT_ARCHIVED', 'The selected session is no longer archived.')
      }
      await rm(sessionDirectory.path, { recursive: true, force: true })
      await this.#requireAbsent(sessionDirectory.path)
      if (!(await this.#setPhase(id, 'files-removed', sessionDirectory.relativeDirectory))) {
        return 'pending'
      }
      return this.#finishRemovedFiles(id)
    } catch (error) {
      return this.#failure(
        id,
        error instanceof ArchiveManagerError ? error.code : 'DELETE_FAILED',
        error instanceof ArchiveManagerError
          ? error.message
          : 'The archived session could not be deleted safely.',
      )
    }
  }

  async #disposeResident(id) {
    const sessions = this.runtime?.get?.('sessions')
    const agents = this.runtime?.get?.('agents')
    if (typeof sessions?.get !== 'function' || typeof agents?.get !== 'function') return false

    const session = sessions.get(id)
    if (session === undefined) return true

    const agent = agents.get(id)
    let converged = true
    if (agent !== undefined) {
      if (typeof agent.cancel !== 'function' || typeof agent.whenIdle !== 'function'
        || typeof agent.scope?.dispose !== 'function') {
        converged = false
      } else {
        try {
          await agent.cancel({ kind: 'disposed' })
          converged = await this.#waitForIdle(agent)
        } catch {
          converged = false
        }
      }
    }
    if (typeof sessions.flush !== 'function') return false
    try {
      await sessions.flush(session)
    } catch {
      return false
    }
    if (!converged) return false

    try {
      const sessionEntry = sessions.store instanceof Map ? sessions.store.get(id) : undefined
      const agentEntry = agents.store instanceof Map ? agents.store.get(id) : undefined
      if (typeof sessionEntry?.detach !== 'function') return false
      if (agent !== undefined && (agentEntry === undefined
        || agentEntry.announcing === true
        || typeof agents.detachEntered !== 'function')) return false

      if (agent !== undefined) {
        await agent.scope.dispose()
        agents.detachEntered(agentEntry)
      }
      sessionEntry.detach()
      if (sessions.get(id) !== undefined) return false
      await new Promise((resolve) => setTimeout(resolve, 250))
      return true
    } catch {
      return false
    }
  }

  async #waitForIdle(agent) {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(false), 20_000)
      Promise.resolve(agent.whenIdle()).then(
        () => {
          clearTimeout(timeout)
          resolve(true)
        },
        () => {
          clearTimeout(timeout)
          resolve(false)
        },
      )
    })
  }

  async #markPending(id) {
    try {
      if (typeof this.pendingStore?.addMany !== 'function') return false
      await this.pendingStore.addMany([id])
      return true
    } catch {
      return false
    }
  }

  async #pendingRecords() {
    await this.pendingStore?.discardInvalid?.()
    let records
    if (typeof this.pendingStore?.listRecords === 'function') {
      records = await this.pendingStore.listRecords()
    } else {
      records = (await this.pendingStore.list()).map((id) => ({ id, phase: 'prepared' }))
    }
    return records.filter((record) => isOpaqueSessionId(record?.id))
  }

  async #setPhase(id, phase, relativeDirectory) {
    try {
      if (typeof this.pendingStore?.setPhaseMany !== 'function') return false
      await this.pendingStore.setPhaseMany([id], phase, relativeDirectory)
      return true
    } catch {
      return false
    }
  }

  async #canFinishRemovedFiles(id, record) {
    if (record?.phase !== 'removing-files' && record?.phase !== 'files-removed') return false
    const directory = await this.#pendingSessionDirectory(id, record.directory)
    return directory !== undefined && await this.#isAbsent(directory)
  }

  async #finishRemovedFiles(id) {
    const state = this.registry.state
    const archivedIds = this.#archivedIds(state)
    if (!archivedIds.includes(id)) {
      await this.pendingStore.removeMany([id])
      return 'pending'
    }
    if (!(await this.#detachWorkspaceReferences(id))) return 'pending'
    if (!(await this.#purgeRuntimeCaches(id))) return 'pending'
    await this.registry.setState({
      ...state,
      archivedSessionIds: archivedIds.filter((candidate) => candidate !== id),
    })
    await this.pendingStore.removeMany([id])
    return 'succeeded'
  }

  async #detachWorkspaceReferences(id) {
    if (typeof this.registry.list !== 'function') return true
    try {
      for (const workspace of this.registry.list()) {
        if (!workspace?.sessionIds?.map(String).includes(id)) continue
        if (typeof workspace.detachSession !== 'function') return false
        await workspace.detachSession(id)
        if (workspace.sessionIds?.map(String).includes(id)) return false
      }
      return true
    } catch {
      return false
    }
  }

  async #purgeRuntimeCaches(id) {
    try {
      const coordinator = this.persistence.coordinator
      if (coordinator !== undefined) {
        if (typeof coordinator.invalidate === 'function') {
          await coordinator.invalidate(id)
        } else {
          let observed = false
          if (coordinator.states instanceof Map) {
            coordinator.states.delete(id)
            observed = true
          }
          if (typeof coordinator.preparations?.invalidate === 'function') {
            coordinator.preparations.invalidate(id)
            observed = true
          }
          if (!observed) return false
        }
      }

      const projectionCache = this.runtime?.get?.('sessionProjectionCache')
      if (projectionCache !== undefined) {
        const table = projectionCache.table
        if (typeof table?.delete !== 'function') return false
        await table.delete(id)
      }

      for (const key of ['headers', 'sessionPaths', 'invalidSessionPaths']) {
        const cache = this.registry[key]
        if (cache !== undefined && typeof cache.delete !== 'function') return false
        cache?.delete(id)
      }
      return true
    } catch {
      return false
    }
  }

  async #sessionDirectory(id, header, location) {
    if (typeof location?.path !== 'string' || !isAbsolute(location.path)) return undefined
    const root = await this.#managedSessionRoot()
    if (root === undefined) return undefined
    try {
      const expectedProjectKey = persistenceProjectKey(header?.cwd)
      if (expectedProjectKey === undefined) return undefined
      const artifact = await realpath(location.path)
      const directory = dirname(artifact)
      if (!isContained(root, directory)) return undefined
      if (basename(artifact) !== 'session.jsonl'
        && basename(artifact) !== 'session.jsonl.zstd') return undefined
      const pathFromRoot = relative(root, directory)
      const parts = rc8DirectoryParts(pathFromRoot, id, expectedProjectKey)
      if (parts === undefined) return undefined
      return { path: directory, relativeDirectory: join(...parts) }
    } catch {
      return undefined
    }
  }

  async #pendingSessionDirectory(id, relativeDirectory) {
    const parts = rc8DirectoryParts(relativeDirectory, id)
    if (parts === undefined) return undefined
    const root = await this.#managedSessionRoot()
    if (root === undefined) return undefined
    const directory = join(root, ...parts)
    if (!isContained(root, directory)) return undefined
    try {
      let ancestor = directory
      while (true) {
        try {
          const canonical = await realpath(ancestor)
          return isContained(root, canonical) ? directory : undefined
        } catch (error) {
          if (error?.code !== 'ENOENT') return undefined
          const parent = dirname(ancestor)
          if (parent === ancestor) return undefined
          ancestor = parent
        }
      }
    } catch {
      return undefined
    }
  }

  async #managedSessionRoot() {
    const configured = Object.hasOwn(this.runtime ?? {}, 'managedSessionRoot')
      ? this.runtime.managedSessionRoot
      : this.persistence.root
    if (typeof configured !== 'string' || !isAbsolute(configured)) return undefined
    try {
      return await realpath(configured)
    } catch {
      return undefined
    }
  }

  async #isAbsent(directory) {
    try {
      await lstat(directory)
      return false
    } catch (error) {
      return error?.code === 'ENOENT'
    }
  }

  async #requireAbsent(directory) {
    try {
      await lstat(directory)
    } catch (error) {
      if (error?.code === 'ENOENT') return
    }
    throw new ArchiveManagerError(
      'DELETE_UNCONFIRMED',
      'The archived session deletion could not be confirmed.',
    )
  }

  #failure(id, code, message) {
    return { id, code, message }
  }

  #archivedIds(state = this.registry.state) {
    if (!Array.isArray(state?.archivedSessionIds)) {
      throw new ArchiveManagerError(
        'UNSUPPORTED_RUNTIME',
        'This DSH runtime has no archived-session registry state.',
      )
    }
    return state.archivedSessionIds.map(String)
  }

  async #title(id, header) {
    if (typeof header?.title === 'string' && header.title.trim() !== '') return header.title
    if (typeof this.persistence.inspect !== 'function') return undefined
    try {
      const inspection = await this.persistence.inspect(id)
      let title
      for (const event of inspection?.events ?? []) {
        if (event?.type === 'session/title'
          && typeof event.data?.title === 'string'
          && event.data.title.trim() !== '') title = event.data.title
      }
      return title
    } catch {
      return undefined
    }
  }

  #projectArchived(id, header, title) {
    const workspace = this.registry.list?.().find((candidate) =>
      candidate.sessionIds?.map(String).includes(id),
    )
    return {
      id,
      title: title ?? 'Unavailable session',
      createdAt: header?.createdAt ?? null,
      workspaceId: workspace === undefined ? null : String(workspace.id),
      workspaceName: workspace?.name ?? workspace?.title ?? null,
      archived: true,
    }
  }
}
