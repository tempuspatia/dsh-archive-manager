export function fakeRuntime({
  archived = [],
  sessions = [],
  workspaces = [],
  setStateError,
  resident = [],
  disposeSucceeds = true,
  locations = {},
  listError,
  locateError,
} = {}) {
  const workspaceRegistry = {
    state: { archivedSessionIds: [...archived] },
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
      return workspaces.map((workspace) => ({ ...workspace }))
    },
  }

  const residentIds = new Set(resident.map(String))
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
      cancel() {},
      async whenIdle() {},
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
    async flush() {},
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
      return locations[String(header.id)]
    },
  }

  return {
    workspaceRegistry,
    sessionPersistence: persistence,
    get(key) {
      if (key === 'sessions') return sessionService
      if (key === 'agents') return agentService
    },
  }
}

export function memoryPendingStore(initialIds = [], { removeError, addError } = {}) {
  const ids = new Set(initialIds)
  return {
    async list() {
      return [...ids]
    },
    async removeMany(sessionIds) {
      if (removeError) throw removeError
      for (const id of sessionIds) ids.delete(id)
    },
    async addMany(sessionIds) {
      if (addError) throw addError
      for (const id of sessionIds) ids.add(id)
    },
  }
}
