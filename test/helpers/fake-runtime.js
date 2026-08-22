export function fakeRuntime({ archived = [], sessions = [], workspaces = [] } = {}) {
  const workspaceRegistry = {
    state: { archivedSessionIds: [...archived] },
    get archivedSessionIds() {
      return this.state.archivedSessionIds
    },
    async setState(nextState) {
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

export function memoryPendingStore(initialIds = []) {
  const ids = new Set(initialIds)
  return {
    async list() {
      return [...ids]
    },
    async removeMany(sessionIds) {
      for (const id of sessionIds) ids.delete(id)
    },
  }
}
