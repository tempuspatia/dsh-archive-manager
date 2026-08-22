import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, registerRoutes } from '../lib/index.js'

const prefix = '/plugins/dsh-archive-manager'

function fakeRouter() {
  const routes = new Map()
  return {
    register({ path, handler }) {
      routes.set(path, handler)
    },
    async request(method, path, body, headers = {}) {
      const response = {
        status: undefined,
        headers: undefined,
        text: undefined,
        writeHead(status, responseHeaders) {
          this.status = status
          this.headers = responseHeaders
        },
        end(value = '') {
          this.text = String(value)
        },
      }
      await routes.get(path)({ method, headers, body }, response)
      return { ...response, body: response.text === undefined ? undefined : JSON.parse(response.text) }
    },
    post(path, body, headers) {
      return this.request('POST', path, body, headers)
    },
    get(path) {
      return this.request('GET', path)
    },
  }
}

function fakeArchiveService() {
  const calls = { delete: [], unarchive: [] }
  return {
    calls,
    persistence: {},
    async list() {
      return {
        sessions: [{
          id: 'a',
          title: 'Old work',
          createdAt: null,
          workspaceId: 'workspace-a',
          workspaceName: 'Archive project',
          archived: true,
          path: '/must-not-leak',
          content: 'must-not-leak',
        }],
      }
    },
    async delete(ids) {
      calls.delete.push(ids)
      return { succeeded: ids, pending: [], failed: [] }
    },
    async unarchive(ids) {
      calls.unarchive.push(ids)
    },
  }
}

test('rejects an unguarded delete and forwards a guarded delete', async () => {
  const app = fakeRouter()
  const service = fakeArchiveService()
  registerRoutes(app, service)

  assert.equal((await app.post(`${prefix}/delete`, { sessionIds: ['a'] })).status, 403)
  assert.equal(
    (await app.post(`${prefix}/delete`, { sessionIds: ['a'] }, { 'x-dsh-archive-manager': '1' })).status,
    200,
  )
  assert.deepEqual(service.calls.delete, [['a']])
})

test('projects only public archive state', async () => {
  const app = fakeRouter()
  registerRoutes(app, fakeArchiveService())

  assert.deepEqual((await app.get(`${prefix}/state`)).body, {
    sessions: [{
      id: 'a',
      title: 'Old work',
      createdAt: null,
      workspaceId: 'workspace-a',
      workspaceName: 'Archive project',
      archived: true,
    }],
  })
})

test('waits for all host services and a configured managed session root', () => {
  const routes = []
  const listeners = new Map()
  const services = new Map()
  let effects = 0
  const ctx = {
    get(key) {
      return services.get(key)
    },
    on(event, listener) {
      listeners.set(event, listener)
    },
    effect(register) {
      effects += 1
      register()
    },
  }
  apply(ctx, { managedSessionRoot: '/configured/sessions', dataDirectory: '/configured/data' })
  assert.equal(routes.length, 0)

  services.set('webServer', { register(route) { routes.push(route) } })
  listeners.get('internal/service')('webServer')
  services.set('workspaceRegistry', {
    state: { archivedSessionIds: [] },
    async setState() {},
  })
  listeners.get('internal/service')('workspaceRegistry')
  services.set('sessionPersistence', {
    async list() { return [] },
    async locate() {},
    async inspect() {},
  })
  listeners.get('internal/service')('sessionPersistence')

  assert.equal(routes.length, 4)
  assert.equal(effects, 4)
})
