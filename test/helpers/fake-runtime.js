export function fakeRuntime({
  archived = [],
  sessions = [],
  workspaces = [],
  setStateError,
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

  return {
    workspaceRegistry,
    persistence: {
      async list() {
        return sessions.map((session) => ({ ...session }))
      },
    },
  }
}

export function memoryPendingStore(initialIds = [], { removeError } = {}) {
  const ids = new Set(initialIds)
  return {
    async list() {
      return [...ids]
    },
    async removeMany(sessionIds) {
      if (removeError) throw removeError
      for (const id of sessionIds) ids.delete(id)
    },
  }
}
