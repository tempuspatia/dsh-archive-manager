import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

async function loadClientHelpers() {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  let clientModule
  const window = {
    __ModuleLoader__: {
      load(definition) {
        clientModule = definition.factory((specifier) => {
          if (specifier === 'react/jsx-runtime' || specifier === 'react') return {}
          throw new Error(`Unexpected client dependency: ${specifier}`)
        })
      },
    },
  }
  runInNewContext(source, { window })
  return clientModule
}

const rows = [
  {
    id: 'a',
    title: 'Medical notes',
    workspaceId: 'workspace-a',
    workspaceName: 'Archive Project',
  },
  {
    id: 'b2',
    title: 'Planning',
    workspaceId: 'workspace-b',
    workspaceName: 'Operations',
  },
]

test('filters by title, workspace name, workspace ID, and opaque ID', async () => {
  const { filterSessions } = await loadClientHelpers()

  assert.deepEqual(Array.from(filterSessions(rows, 'medical'), (row) => row.id), ['a'])
  assert.deepEqual(Array.from(filterSessions(rows, 'archive project'), (row) => row.id), ['a'])
  assert.deepEqual(Array.from(filterSessions(rows, 'workspace-a'), (row) => row.id), ['a'])
  assert.deepEqual(Array.from(filterSessions(rows, 'B2'), (row) => row.id), ['b2'])
})

test('groups sessions by workspace without exposing any storage fields', async () => {
  const { groupSessions } = await loadClientHelpers()
  const sessions = [
    ...rows,
    { id: 'c', title: 'Loose session', workspaceId: null, workspaceName: null },
    { id: 'secret', title: 'Safe row', workspaceId: 'workspace-a', path: '/private/session' },
  ]

  assert.deepEqual(JSON.parse(JSON.stringify(groupSessions(sessions))), [
    {
      id: 'workspace-a',
      name: 'Archive Project',
      sessions: [rows[0], { id: 'secret', title: 'Safe row', workspaceId: 'workspace-a' }],
    },
    { id: 'workspace-b', name: 'Operations', sessions: [rows[1]] },
    {
      id: null,
      name: null,
      sessions: [{ id: 'c', title: 'Loose session', workspaceId: null, workspaceName: null }],
    },
  ])
})

test('submits destructive IDs only after exact-count irreversible confirmation', async () => {
  const { createSelectionState } = await loadClientHelpers()
  const state = createSelectionState([{ id: 'a' }, { id: 'b2' }])

  state.requestDelete(['a', 'b2'])
  assert.equal(state.consumeConfirmedDelete(), null)
  assert.deepEqual(JSON.parse(JSON.stringify(state.deleteConfirmation('en'))), {
    count: 2,
    title: 'Permanently delete 2 archived sessions?',
    body: 'This action cannot be undone.',
  })
  assert.deepEqual(JSON.parse(JSON.stringify(state.deleteConfirmation('zh'))), {
    count: 2,
    title: '永久删除 2 个已归档会话？',
    body: '此操作不可撤销。',
  })

  state.confirmDelete()
  assert.deepEqual(Array.from(state.consumeConfirmedDelete()), ['a', 'b2'])
  assert.equal(state.consumeConfirmedDelete(), null)
})

test('disables every action that overlaps an in-flight session', async () => {
  const { createSelectionState } = await loadClientHelpers()
  const state = createSelectionState(rows)

  state.beginAction(['a'])
  assert.equal(state.isActionDisabled(['a']), true)
  assert.equal(state.isActionDisabled(['a', 'b2']), true)
  assert.equal(state.isActionDisabled(['b2']), false)

  state.endAction(['a'])
  assert.equal(state.isActionDisabled(['a']), false)
})

test('exposes bilingual labels for the Settings registration and actions', async () => {
  const { locales } = await loadClientHelpers()

  assert.equal(locales.en.nav, 'Archived Sessions')
  assert.equal(locales.zh.nav, '已归档会话')
  assert.equal(locales.en.restore, 'Restore')
  assert.equal(locales.zh.restore, '恢复')
  assert.equal(locales.en.delete, 'Delete')
  assert.equal(locales.zh.delete, '删除')
})

test('reports delete outcome counts and alerts for pending or failed sessions', async () => {
  const { describeDeleteOutcome } = await loadClientHelpers()
  const result = { succeeded: ['a', 'b2'], pending: ['c'], failed: [{ id: 'd' }] }

  assert.deepEqual(JSON.parse(JSON.stringify(describeDeleteOutcome(result, 'en'))), {
    kind: 'alert',
    text: 'Deleted: 2 · Pending: 1 · Failed: 1',
  })
  assert.deepEqual(JSON.parse(JSON.stringify(describeDeleteOutcome(result, 'zh'))), {
    kind: 'alert',
    text: '已删除：2 · 待处理：1 · 失败：1',
  })
  assert.deepEqual(JSON.parse(JSON.stringify(describeDeleteOutcome({
    succeeded: ['a'],
    pending: [],
    failed: [],
  }, 'en'))), {
    kind: 'status',
    text: 'Deleted: 1 · Pending: 0 · Failed: 0',
  })
})

test('does not claim mutation reconciliation when refresh fails', async () => {
  const { mutationNotice } = await loadClientHelpers()

  assert.deepEqual(JSON.parse(JSON.stringify(mutationNotice('restore', null, false, 'en'))), {
    kind: 'alert',
    retry: true,
    text: 'Archive change was accepted, but the archived-session list could not be refreshed. Retry.',
  })
  assert.deepEqual(JSON.parse(JSON.stringify(mutationNotice('delete', {
    succeeded: ['a'],
    pending: ['b2'],
    failed: [],
  }, false, 'zh'))), {
    kind: 'alert',
    retry: true,
    text: '已删除：1 · 待处理：1 · 失败：0 归档更改已接受，但无法刷新已归档会话列表。请重试。',
  })
})

test('maps public error codes without exposing backend English in Chinese', async () => {
  const { publicErrorMessage } = await loadClientHelpers()

  assert.equal(
    publicErrorMessage('SESSION_NOT_ARCHIVED', 'zh'),
    '一个或多个选中会话已不再归档。请刷新后重试。',
  )
  assert.equal(
    publicErrorMessage('EXPORT_TOO_LARGE', 'en'),
    'The selected sessions exceed the 2 GiB export limit.',
  )
  assert.equal(
    publicErrorMessage('EXPORT_STREAMING_UNSUPPORTED', 'zh'),
    '此浏览器不支持流式导出。',
  )
  assert.equal(
    publicErrorMessage('EXPORT_CLEANUP_FAILED', 'en'),
    'Temporary export cleanup failed. Retry the export.',
  )
  assert.equal(publicErrorMessage('UNKNOWN_CODE', 'zh'), '归档管理器遇到意外错误。')
})

test('refuses export before the POST when streaming file save is unsupported', async () => {
  const { downloadExport } = await loadClientHelpers()
  let fetched = false

  await assert.rejects(downloadExport(['a'], {
    showSaveFilePicker: undefined,
    async fetch() { fetched = true },
  }), { code: 'EXPORT_STREAMING_UNSUPPORTED' })

  assert.equal(fetched, false)
})

test('opens a file on the user action and streams guarded export chunks without a blob', async () => {
  const { downloadExport } = await loadClientHelpers()
  const events = []
  const chunks = []
  const writable = {
    async write(chunk) { chunks.push(Buffer.from(chunk)) },
    async close() { events.push('close') },
    async abort() { events.push('abort') },
  }
  const response = {
    ok: true,
    body: {
      async pipeTo(destination) {
        events.push('pipe')
        await destination.write(Uint8Array.from([1, 2]))
        await destination.write(Uint8Array.from([3]))
        await destination.close()
      },
    },
    async blob() { throw new Error('blob buffering must never happen') },
  }
  let request

  await downloadExport(['a'], {
    async showSaveFilePicker(options) {
      events.push('picker')
      assert.equal(options.suggestedName, 'dsh-archived-sessions.zip')
      return {
        async createWritable() {
          events.push('writable')
          return writable
        },
      }
    },
    async fetch(url, options) {
      events.push('fetch')
      request = { url, options }
      return response
    },
  })

  assert.deepEqual(events, ['picker', 'writable', 'fetch', 'pipe', 'close'])
  assert.equal(Buffer.concat(chunks).toString('hex'), '010203')
  assert.equal(request.url, '/plugins/dsh-archive-manager/export')
  assert.deepEqual(JSON.parse(JSON.stringify(request.options)), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-archive-manager': '1' },
    body: JSON.stringify({ sessionIds: ['a'] }),
  })
})

test('aborts the chosen local file when the export stream fails', async () => {
  const { downloadExport } = await loadClientHelpers()
  let aborted = 0
  const failure = new Error('stream failed')
  const writable = {
    async abort(error) {
      aborted += 1
      assert.equal(error, failure)
    },
  }

  await assert.rejects(downloadExport(['a'], {
    async showSaveFilePicker() {
      return { async createWritable() { return writable } }
    },
    async fetch() {
      return { ok: true, body: { async pipeTo() { throw failure } } }
    },
  }), failure)

  assert.equal(aborted, 1)
})

test('assembles the bilingual Settings section through slots and locale services', async () => {
  const client = await loadClientHelpers()
  const registrations = []
  let activeLanguage = 'en'
  let injectedSlot
  let section
  let component
  const context = {
    effect(setup) {
      registrations.push(setup())
    },
    get(name) {
      assert.equal(name, 'sessions')
      return { refresh() {} }
    },
    locale: {
      register(namespace, dictionaries) {
        assert.equal(namespace, 'settings.dsh-archive-manager')
        assert.equal(dictionaries, client.locales)
        return () => {}
      },
      bind(namespace) {
        assert.equal(namespace, 'settings.dsh-archive-manager')
        return (key) => client.locales[activeLanguage][key]
      },
    },
    slots: {
      inject(name, mount) {
        injectedSlot = name
        return mount()
      },
      register(options, registeredComponent) {
        section = options
        component = registeredComponent
        return () => {}
      },
    },
  }

  client.apply(context)

  assert.equal(injectedSlot, 'settings.section')
  assert.equal(section.name, 'settings.section')
  assert.equal(section.id, 'dsh-archive-manager')
  assert.equal(section.locale, 'settings.dsh-archive-manager')
  assert.equal(section.label(), 'Archived Sessions')
  activeLanguage = 'zh'
  assert.equal(section.label(), '已归档会话')
  assert.equal(typeof section.inject().refreshSidebar, 'function')
  assert.equal(typeof component, 'function')
  assert.equal(registrations.length, 2)
})
