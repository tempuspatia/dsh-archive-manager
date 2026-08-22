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
