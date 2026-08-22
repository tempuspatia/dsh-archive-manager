import { ArchiveManagerError, requireSessionIds } from './contracts.js'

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
  const persistence = runtime?.sessionPersistence ?? runtime?.persistence
  if (typeof persistence?.list !== 'function') {
    throw new ArchiveManagerError(
      'UNSUPPORTED_RUNTIME',
      'This DSH runtime cannot list archived session metadata.',
    )
  }
  return persistence
}

export class ArchiveService {
  #mutation = Promise.resolve()

  constructor(runtime, pendingStore) {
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

      await this.registry.setState({
        ...state,
        archivedSessionIds: archivedIds.filter((id) => !selected.has(id)),
      })
      await this.pendingStore.removeMany(ids)
    })
    this.#mutation = run.catch(() => {})
    return run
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
      workspacePath: workspace?.path ?? null,
      archived: true,
    }
  }
}
