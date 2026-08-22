export function fakeRuntime({
  archived = [],
  sessions = [],
  workspaces = [],
  setStateError,
  resident = [],
  disposeSucceeds = true,
  locations = {},
  inspections = {},
  listError,
  inspectError,
  locateError,
  managedSessionRoot,
  onLocate,
  idleError,
  registryCaches = {},
  persistenceCoordinator,
  sessionProjectionCache,
} = {}) {
  const workspaceEntities = workspaces.map((workspace) => ({
    ...workspace,
    sessionIds: [...workspace.sessionIds],
    async detachSession(sessionId) {
      this.sessionIds = this.sessionIds.filter((id) => String(id) !== String(sessionId))
    },
  }))
  const workspaceRegistry = {
    state: { archivedSessionIds: [...archived] },
    headers: registryCaches.headers,
    sessionPaths: registryCaches.sessionPaths,
    invalidSessionPaths: registryCaches.invalidSessionPaths,
    setStateCalls: 0,
    get archivedSessionIds() {
      return this.state.archivedSessionIds
    },
    async setState(nextState) {
      this.setStateCalls += 1
      if (setStateError) throw setStateError
      this.state = nextState
    },
    list() {
      return workspaceEntities
    },
  }

  const residentIds = new Set(resident.map(String))
  const lifecycle = { cancelledIds: [], flushedIds: [] }
  const residentSessions = new Map(
    [...residentIds].map((id) => [id, { id }]),
  )
  const sessionEntries = new Map(
    [...residentIds].map((id) => [id, {
      detach() {
        if (disposeSucceeds) residentSessions.delete(id)
      },
    }]),
  )
  const agents = new Map(
    [...residentIds].map((id) => [id, {
      cancel() {
        lifecycle.cancelledIds.push(id)
      },
      async whenIdle() {
        if (idleError) throw idleError
      },
      scope: { async dispose() {} },
    }]),
  )
  const agentEntries = new Map(
    [...residentIds].map((id) => [id, { id }]),
  )
  const sessionService = {
    get(id) {
      return residentSessions.get(String(id))
    },
    async flush(session) {
      lifecycle.flushedIds.push(String(session.id))
    },
    store: sessionEntries,
  }
  const agentService = {
    get(id) {
      return agents.get(String(id))
    },
    store: agentEntries,
    detachEntered(entry) {
      agents.delete(String(entry.id))
    },
  }
  const persistence = {
    async list() {
      if (listError) throw listError
      return sessions.map((session) => ({ ...session }))
    },
    async locate(header) {
      if (locateError) throw locateError
      onLocate?.(workspaceRegistry)
      return locations[String(header.id)]
    },
    async inspect(id) {
      if (inspectError) throw inspectError
      return inspections[String(id)]
    },
    coordinator: persistenceCoordinator,
  }

  return {
    workspaceRegistry,
    managedSessionRoot,
    lifecycle,
    isResident(id) {
      return residentSessions.has(String(id))
    },
    sessionPersistence: persistence,
    get(key) {
      if (key === 'sessions') return sessionService
      if (key === 'agents') return agentService
      if (key === 'sessionProjectionCache') return sessionProjectionCache
    },
  }
}

export function memoryPendingStore(initialRecords = [], { removeError, addError, setPhaseError } = {}) {
  const records = new Map(initialRecords.map((record) => {
    if (typeof record === 'string') return [record, { phase: 'prepared' }]
    return [String(record.id), {
      phase: record.phase,
      ...(record.directory === undefined ? {} : { directory: record.directory }),
    }]
  }))
  return {
    async list() {
      return [...records.keys()]
    },
    async listRecords() {
      return [...records].map(([id, record]) => ({ id, ...record }))
    },
    async removeMany(sessionIds) {
      if (removeError) throw removeError
      for (const id of sessionIds) records.delete(id)
    },
    async addMany(sessionIds) {
      if (addError) throw addError
      for (const id of sessionIds) records.set(id, records.get(id) ?? { phase: 'prepared' })
    },
    async setPhaseMany(sessionIds, phase, directory) {
      if (setPhaseError) throw setPhaseError
      for (const id of sessionIds) records.set(id, {
        phase,
        ...(directory === undefined ? {} : { directory }),
      })
    },
    async discardInvalid() {
      for (const id of records.keys()) {
        if (!/^[A-Za-z0-9_-]+$/.test(id)) records.delete(id)
      }
    },
  }
}
