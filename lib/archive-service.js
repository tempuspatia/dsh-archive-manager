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
    const headers = await this.persistence.list()
    const headerById = new Map(headers.map((header) => [String(header.id), header]))
    return {
      sessions: ids.map((id) => this.#projectArchived(id, headerById.get(id))),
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
      if (await this.#canFinishRemovedFiles(id, pendingRecord?.phase)) {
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
      const sessionDirectory = await this.#sessionDirectory(id, location)
      if (sessionDirectory === undefined) return 'pending'

      if (!this.#archivedIds().includes(id)) {
        await this.pendingStore.removeMany([id])
        return this.#failure(id, 'SESSION_NOT_ARCHIVED', 'The selected session is no longer archived.')
      }

      if (!(await this.#setPhase(id, 'removing-files'))) return 'pending'
      if (!this.#archivedIds().includes(id)) {
        await this.pendingStore.removeMany([id])
        return this.#failure(id, 'SESSION_NOT_ARCHIVED', 'The selected session is no longer archived.')
      }
      await rm(sessionDirectory, { recursive: true, force: true })
      await this.#requireAbsent(sessionDirectory)
      if (!(await this.#setPhase(id, 'files-removed'))) return 'pending'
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

  async #setPhase(id, phase) {
    try {
      if (typeof this.pendingStore?.setPhaseMany !== 'function') return false
      await this.pendingStore.setPhaseMany([id], phase)
      return true
    } catch {
      return false
    }
  }

  async #canFinishRemovedFiles(id, phase) {
    if (phase !== 'removing-files' && phase !== 'files-removed') return false
    const directory = await this.#expectedSessionDirectory(id)
    return directory !== undefined && await this.#isAbsent(directory)
  }

  async #finishRemovedFiles(id) {
    const state = this.registry.state
    const archivedIds = this.#archivedIds(state)
    if (!archivedIds.includes(id)) {
      await this.pendingStore.removeMany([id])
      return 'pending'
    }
    await this.registry.setState({
      ...state,
      archivedSessionIds: archivedIds.filter((candidate) => candidate !== id),
    })
    await this.pendingStore.removeMany([id])
    return 'succeeded'
  }

  async #sessionDirectory(id, location) {
    if (typeof location?.path !== 'string' || !isAbsolute(location.path)) return undefined
    const root = await this.#managedSessionRoot()
    if (root === undefined) return undefined
    try {
      const artifact = await realpath(location.path)
      const directory = dirname(artifact)
      const pathFromRoot = relative(root, directory)
      if (isAbsolute(pathFromRoot) || pathFromRoot === '..'
        || pathFromRoot.startsWith(`..${sep}`)) return undefined
      if (basename(artifact) !== 'session.json' || pathFromRoot !== id) return undefined
      return directory
    } catch {
      return undefined
    }
  }

  async #expectedSessionDirectory(id) {
    const root = await this.#managedSessionRoot()
    return root === undefined ? undefined : join(root, id)
  }

  async #managedSessionRoot() {
    const configured = this.runtime?.managedSessionRoot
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

  #projectArchived(id, header) {
    const workspace = this.registry.list?.().find((candidate) =>
      candidate.sessionIds?.map(String).includes(id),
    )
    return {
      id,
      title: header?.title ?? 'Unavailable session',
      createdAt: header?.createdAt ?? null,
      workspaceId: workspace === undefined ? null : String(workspace.id),
      workspaceName: workspace?.name ?? workspace?.title ?? null,
      archived: true,
    }
  }
}
