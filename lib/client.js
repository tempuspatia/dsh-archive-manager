// Browser bundle for the DSH rc.8 lazy-CJS module loader.
window.__ModuleLoader__.load({
  id: 'dsh-archive-manager',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const jsx = require('react/jsx-runtime')
    const React = require('react')

    const SETTINGS_NS = 'settings.dsh-archive-manager'
    const API_BASE = '/plugins/dsh-archive-manager'
    const GUARD_HEADER = 'x-dsh-archive-manager'
    const STYLE_ID = 'dsh-archive-manager-css'
    const PUBLIC_FIELDS = [
      'id',
      'title',
      'createdAt',
      'workspaceId',
      'workspaceName',
      'archived',
    ]

    const locales = {
      en: {
        nav: 'Archived Sessions',
        title: 'Archived Sessions',
        search: 'Search by title, workspace, workspace ID, or session ID',
        loading: 'Loading archived sessions…',
        empty: 'No archived sessions',
        noResults: 'No archived sessions match your search',
        loadError: 'Archived sessions could not be loaded.',
        retry: 'Retry',
        ungrouped: 'No workspace',
        untitled: 'Untitled session',
        select: 'Select',
        selectAll: 'Select all results',
        selected: 'selected',
        restore: 'Restore',
        export: 'Export',
        delete: 'Delete',
        cancel: 'Cancel',
        actionPending: 'Action in progress…',
        restored: 'Archived sessions restored.',
        exported: 'Export downloaded.',
        refreshFailed: 'Archive change was accepted, but the archived-session list could not be refreshed. Retry.',
        outcomeDeleted: 'Deleted',
        outcomePending: 'Pending',
        outcomeFailed: 'Failed',
        'error.INVALID_SESSION_IDS': 'Select valid archived sessions and try again.',
        'error.MUTATION_GUARD_REQUIRED': 'This archive action was rejected. Reload and try again.',
        'error.SESSION_NOT_ARCHIVED': 'One or more selected sessions are no longer archived. Refresh and try again.',
        'error.EXPORT_TOO_LARGE': 'The selected sessions exceed the 2 GiB export limit.',
        'error.EXPORT_UNAVAILABLE': 'A selected session could not be exported safely.',
        'error.EXPORT_CLEANUP_FAILED': 'Temporary export cleanup failed. Retry the export.',
        'error.EXPORT_STREAMING_UNSUPPORTED': 'Streaming export is not supported by this browser.',
        'error.INTERNAL_ERROR': 'Archive Manager encountered an unexpected error.',
      },
      zh: {
        nav: '已归档会话',
        title: '已归档会话',
        search: '按标题、工作区、工作区 ID 或会话 ID 搜索',
        loading: '正在加载已归档会话…',
        empty: '暂无已归档会话',
        noResults: '没有匹配的已归档会话',
        loadError: '无法加载已归档会话。',
        retry: '重试',
        ungrouped: '无工作区',
        untitled: '未命名会话',
        select: '选择',
        selectAll: '选择全部结果',
        selected: '已选',
        restore: '恢复',
        export: '导出',
        delete: '删除',
        cancel: '取消',
        actionPending: '正在执行操作…',
        restored: '已恢复已归档会话。',
        exported: '已下载导出文件。',
        refreshFailed: '归档更改已接受，但无法刷新已归档会话列表。请重试。',
        outcomeDeleted: '已删除',
        outcomePending: '待处理',
        outcomeFailed: '失败',
        'error.INVALID_SESSION_IDS': '请选择有效的已归档会话后重试。',
        'error.MUTATION_GUARD_REQUIRED': '归档操作已被拒绝。请重新加载后重试。',
        'error.SESSION_NOT_ARCHIVED': '一个或多个选中会话已不再归档。请刷新后重试。',
        'error.EXPORT_TOO_LARGE': '选中会话超过 2 GiB 导出限制。',
        'error.EXPORT_UNAVAILABLE': '无法安全导出某个选中会话。',
        'error.EXPORT_CLEANUP_FAILED': '临时导出清理失败。请重试导出。',
        'error.EXPORT_STREAMING_UNSUPPORTED': '此浏览器不支持流式导出。',
        'error.INTERNAL_ERROR': '归档管理器遇到意外错误。',
      },
    }

    function publicSession(session) {
      const projected = {}
      for (const field of PUBLIC_FIELDS) {
        if (Object.hasOwn(session, field)) projected[field] = session[field]
      }
      return projected
    }

    function foldSearch(value) {
      return String(value ?? '').trim().toLocaleLowerCase()
    }

    function filterSessions(sessions, query) {
      const needle = foldSearch(query)
      if (needle === '') return [...sessions]
      return sessions.filter((session) => [
        session.title,
        session.workspaceName,
        session.workspaceId,
        session.id,
      ].some((value) => foldSearch(value).includes(needle)))
    }

    function groupSessions(sessions) {
      const groups = new Map()
      for (const source of sessions) {
        const session = publicSession(source)
        const id = typeof session.workspaceId === 'string' && session.workspaceId !== ''
          ? session.workspaceId
          : null
        if (!groups.has(id)) {
          groups.set(id, {
            id,
            name: typeof session.workspaceName === 'string' && session.workspaceName !== ''
              ? session.workspaceName
              : null,
            sessions: [],
          })
        }
        const group = groups.get(id)
        if (group.name === null && typeof session.workspaceName === 'string'
          && session.workspaceName !== '') group.name = session.workspaceName
        group.sessions.push(session)
      }
      const result = [...groups.values()]
      result.sort((left, right) => {
        if ((left.id === null) !== (right.id === null)) return left.id === null ? 1 : -1
        return 0
      })
      return result
    }

    function normalizedKnownIds(value, knownIds) {
      if (!Array.isArray(value)) return []
      return [...new Set(value.filter((id) => typeof id === 'string' && knownIds.has(id)))]
    }

    function createSelectionState(sessions = []) {
      const knownIds = new Set(sessions.map((session) => session?.id).filter((id) => typeof id === 'string'))
      const selected = new Set()
      const inFlight = new Set()
      let deleteRequest = null
      let deleteConfirmed = false

      return {
        setSelected(ids, value = true) {
          for (const id of normalizedKnownIds(ids, knownIds)) {
            if (value) selected.add(id)
            else selected.delete(id)
          }
        },
        selectedIds() {
          return [...selected]
        },
        beginAction(ids) {
          for (const id of normalizedKnownIds(ids, knownIds)) inFlight.add(id)
        },
        endAction(ids) {
          for (const id of normalizedKnownIds(ids, knownIds)) inFlight.delete(id)
        },
        isActionDisabled(ids) {
          return normalizedKnownIds(ids, knownIds).some((id) => inFlight.has(id))
        },
        requestDelete(ids) {
          const normalized = normalizedKnownIds(ids, knownIds)
          deleteRequest = normalized.length > 0 ? normalized : null
          deleteConfirmed = false
        },
        deleteConfirmation(locale = 'en') {
          if (deleteRequest === null) return null
          const count = deleteRequest.length
          return locale === 'zh'
            ? { count, title: `永久删除 ${count} 个已归档会话？`, body: '此操作不可撤销。' }
            : { count, title: `Permanently delete ${count} archived session${count === 1 ? '' : 's'}?`, body: 'This action cannot be undone.' }
        },
        confirmDelete() {
          if (deleteRequest !== null) deleteConfirmed = true
        },
        cancelDelete() {
          deleteRequest = null
          deleteConfirmed = false
        },
        consumeConfirmedDelete() {
          if (!deleteConfirmed || deleteRequest === null) return null
          const ids = [...deleteRequest]
          deleteRequest = null
          deleteConfirmed = false
          return ids
        },
      }
    }

    function normalizedLanguage(locale) {
      return locale === 'zh' ? 'zh' : 'en'
    }

    function describeDeleteOutcome(result, locale = 'en') {
      const language = normalizedLanguage(locale)
      const dictionary = locales[language]
      const succeeded = Array.isArray(result?.succeeded) ? result.succeeded.length : 0
      const pending = Array.isArray(result?.pending) ? result.pending.length : 0
      const failed = Array.isArray(result?.failed) ? result.failed.length : 0
      const separator = language === 'zh' ? '：' : ': '
      return {
        kind: pending > 0 || failed > 0 ? 'alert' : 'status',
        text: [
          `${dictionary.outcomeDeleted}${separator}${succeeded}`,
          `${dictionary.outcomePending}${separator}${pending}`,
          `${dictionary.outcomeFailed}${separator}${failed}`,
        ].join(' · '),
      }
    }

    function publicErrorMessage(code, locale = 'en') {
      const dictionary = locales[normalizedLanguage(locale)]
      const key = `error.${typeof code === 'string' ? code : 'INTERNAL_ERROR'}`
      return dictionary[key] ?? dictionary['error.INTERNAL_ERROR']
    }

    function mutationNotice(kind, result, refreshed, locale = 'en') {
      const language = normalizedLanguage(locale)
      const base = kind === 'delete'
        ? describeDeleteOutcome(result, language)
        : { kind: 'status', text: locales[language].restored }
      if (refreshed) return { ...base, retry: false }
      return {
        kind: 'alert',
        retry: true,
        text: kind === 'delete'
          ? `${base.text} ${locales[language].refreshFailed}`
          : locales[language].refreshFailed,
      }
    }

    const CSS = `
.dam-page{display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary);padding:4px 0 24px}
.dam-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.dam-title{font-size:20px;line-height:28px;margin:0}.dam-count{color:var(--dsw-alias-label-secondary);font-size:12px}
.dam-search{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;padding:8px 11px}
.dam-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.dam-selected{font-size:13px;color:var(--dsw-alias-label-secondary)}
.dam-actions{display:flex;gap:8px;flex-wrap:wrap}.dam-btn{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;font-size:13px;padding:6px 11px;cursor:pointer}
.dam-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.dam-btn:disabled{opacity:.45;cursor:default}.dam-danger{color:var(--dsw-alias-state-error-primary)}
.dam-status{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:18px;text-align:center;color:var(--dsw-alias-label-secondary)}.dam-error{color:var(--dsw-alias-state-error-primary)}
.dam-group{display:flex;flex-direction:column;gap:8px}.dam-group-title{font-size:13px;line-height:20px;margin:4px 0;color:var(--dsw-alias-label-secondary)}
.dam-list{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;overflow:hidden}.dam-row{display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--dsw-alias-bg-layer-1)}.dam-row+.dam-row{border-top:1px solid var(--dsw-alias-border-l2)}
.dam-main{display:flex;flex:1;min-width:0;flex-direction:column;gap:2px}.dam-row-title{font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dam-meta{font-size:11px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}.dam-row-actions{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.dam-notice{display:flex;align-items:center;justify-content:space-between;gap:10px;border-radius:9px;background:var(--dsw-alias-interactive-bg-hover);font-size:13px;padding:8px 11px}.dam-pending{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dam-overlay{position:fixed;inset:0;z-index:1000;display:grid;place-items:center;background:rgba(0,0,0,.45);padding:24px}.dam-dialog{width:min(420px,100%);box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:18px;box-shadow:0 18px 60px rgba(0,0,0,.25)}.dam-dialog h3{font-size:16px;margin:0 0 8px}.dam-dialog p{font-size:13px;color:var(--dsw-alias-label-secondary);margin:0 0 18px}.dam-dialog-actions{display:flex;justify-content:flex-end;gap:8px}
@media(max-width:640px){.dam-row{align-items:flex-start;flex-wrap:wrap}.dam-row-actions{width:100%;justify-content:flex-start;padding-left:25px}.dam-head{flex-direction:column}}
`

    function ensureStyle() {
      if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS
      document.head.appendChild(style)
    }

    async function parsePublicError(response) {
      const body = await response.json().catch(() => ({}))
      const error = new Error('Archive Manager request failed.')
      error.code = typeof body?.error?.code === 'string' ? body.error.code : 'INTERNAL_ERROR'
      error.status = response.status
      return error
    }

    async function fetchState() {
      const response = await fetch(`${API_BASE}/state`, { cache: 'no-store' })
      if (!response.ok) throw await parsePublicError(response)
      const body = await response.json()
      return Array.isArray(body.sessions) ? body.sessions.map(publicSession) : []
    }

    async function postJson(path, sessionIds) {
      const response = await fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [GUARD_HEADER]: '1' },
        body: JSON.stringify({ sessionIds }),
      })
      if (!response.ok) throw await parsePublicError(response)
      return response.json().catch(() => ({}))
    }

    function clientError(code) {
      const error = new Error('Archive Manager export failed.')
      error.code = code
      return error
    }

    async function downloadExport(sessionIds, dependencies = {}) {
      const showSaveFilePicker = Object.hasOwn(dependencies, 'showSaveFilePicker')
        ? dependencies.showSaveFilePicker
        : globalThis.showSaveFilePicker
      const fetchExport = Object.hasOwn(dependencies, 'fetch') ? dependencies.fetch : globalThis.fetch
      if (typeof showSaveFilePicker !== 'function') {
        throw clientError('EXPORT_STREAMING_UNSUPPORTED')
      }

      let writable
      try {
        const handle = await showSaveFilePicker({
          suggestedName: 'dsh-archived-sessions.zip',
          types: [{
            description: 'ZIP archive',
            accept: { 'application/zip': ['.zip'] },
          }],
        })
        writable = await handle.createWritable()
        const response = await fetchExport(`${API_BASE}/export`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [GUARD_HEADER]: '1' },
          body: JSON.stringify({ sessionIds }),
        })
        if (!response.ok) throw await parsePublicError(response)
        if (typeof response.body?.pipeTo !== 'function') {
          throw clientError('EXPORT_STREAMING_UNSUPPORTED')
        }
        await response.body.pipeTo(writable, { preventAbort: true })
      } catch (error) {
        if (writable !== undefined && typeof writable.abort === 'function') {
          await writable.abort(error).catch(() => {})
        }
        throw error
      }
    }

    function localeCode(t) {
      try {
        return t('nav') === locales.zh.nav ? 'zh' : 'en'
      } catch {
        return 'en'
      }
    }

    function formatDate(value, language) {
      if (typeof value !== 'number' && typeof value !== 'string') return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      return new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date)
    }

    function ConfirmDialog({ confirmation, t, busy, onConfirm, onCancel }) {
      const cancelRef = React.useRef(null)
      React.useEffect(() => {
        cancelRef.current?.focus?.()
        const handleKey = (event) => {
          if (event.key === 'Escape' && !busy) onCancel()
        }
        document.addEventListener('keydown', handleKey)
        return () => document.removeEventListener('keydown', handleKey)
      }, [busy, onCancel])
      return jsx.jsx('div', {
        className: 'dam-overlay',
        onClick: busy ? undefined : onCancel,
        children: jsx.jsxs('div', {
          className: 'dam-dialog',
          role: 'alertdialog',
          'aria-modal': 'true',
          'aria-labelledby': 'dam-confirm-title',
          'aria-describedby': 'dam-confirm-body',
          onClick: (event) => event.stopPropagation(),
          children: [
            jsx.jsx('h3', { id: 'dam-confirm-title', children: confirmation.title }),
            jsx.jsx('p', { id: 'dam-confirm-body', children: confirmation.body }),
            jsx.jsxs('div', {
              className: 'dam-dialog-actions',
              children: [
                jsx.jsx('button', { ref: cancelRef, type: 'button', className: 'dam-btn', disabled: busy, onClick: onCancel, children: t('cancel') }),
                jsx.jsx('button', { type: 'button', className: 'dam-btn dam-danger', disabled: busy, onClick: onConfirm, children: t('delete') }),
              ],
            }),
          ],
        }),
      })
    }

    function ArchivedSessionsSection({ t, refreshSidebar }) {
      const [sessions, setSessions] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [query, setQuery] = React.useState('')
      const [selected, setSelected] = React.useState(() => new Set())
      const [inFlight, setInFlight] = React.useState(() => new Set())
      const [confirmation, setConfirmation] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const language = localeCode(t)

      const load = React.useCallback(async () => {
        setError(null)
        try {
          const next = await fetchState()
          setSessions(next)
          const nextIds = new Set(next.map((session) => session.id))
          setSelected((current) => new Set([...current].filter((id) => nextIds.has(id))))
          return true
        } catch (loadError) {
          setError(loadError)
          return false
        }
      }, [])
      React.useEffect(() => { void load() }, [load])

      const visible = React.useMemo(
        () => filterSessions(sessions ?? [], query),
        [sessions, query],
      )
      const groups = React.useMemo(() => groupSessions(visible), [visible])
      const selectedIds = (sessions ?? []).filter((session) => selected.has(session.id)).map((session) => session.id)
      const visibleIds = visible.map((session) => session.id)
      const anyPending = inFlight.size > 0
      const overlapsPending = (ids) => ids.some((id) => inFlight.has(id))

      const retryRefresh = async () => {
        if (await load()) {
          setNotice(null)
          refreshSidebar?.()
        }
      }

      const toggleSelection = (ids, checked) => {
        setSelected((current) => {
          const next = new Set(current)
          for (const id of ids) {
            if (checked) next.add(id)
            else next.delete(id)
          }
          return next
        })
      }

      const runAction = async (kind, ids) => {
        if (ids.length === 0 || overlapsPending(ids)) return
        setInFlight((current) => new Set([...current, ...ids]))
        setNotice(null)
        try {
          if (kind === 'export') {
            await downloadExport(ids)
            setNotice({ kind: 'status', retry: false, text: t('exported') })
          } else if (kind === 'restore') {
            await postJson('/unarchive', ids)
            const refreshed = await load()
            setNotice(mutationNotice('restore', null, refreshed, language))
            if (refreshed) refreshSidebar?.()
          } else {
            const result = await postJson('/delete', ids)
            const refreshed = await load()
            setNotice(mutationNotice('delete', result, refreshed, language))
            if (refreshed) refreshSidebar?.()
          }
        } catch (actionError) {
          setNotice({
            kind: 'alert',
            retry: false,
            text: publicErrorMessage(actionError?.code, language),
          })
        } finally {
          setInFlight((current) => {
            const next = new Set(current)
            for (const id of ids) next.delete(id)
            return next
          })
          if (kind === 'delete') setConfirmation(null)
        }
      }

      const askDelete = (ids) => {
        const state = createSelectionState((sessions ?? []).map(({ id }) => ({ id })))
        state.requestDelete(ids)
        setConfirmation({ ...state.deleteConfirmation(language), ids: [...ids] })
      }

      if (sessions === null && error === null) {
        return jsx.jsx('div', { className: 'dam-status', role: 'status', children: t('loading') })
      }
      if (sessions === null && error !== null) {
        return jsx.jsxs('div', {
          className: 'dam-status dam-error',
          role: 'alert',
          children: [
            jsx.jsx('p', { children: publicErrorMessage(error?.code, language) }),
            jsx.jsx('button', { type: 'button', className: 'dam-btn', onClick: load, children: t('retry') }),
          ],
        })
      }

      return jsx.jsxs('div', {
        className: 'dam-page',
        children: [
          jsx.jsxs('div', {
            className: 'dam-head',
            children: [
              jsx.jsx('h2', { className: 'dam-title', children: t('title') }),
              jsx.jsx('span', { className: 'dam-count', children: String((sessions ?? []).length) }),
            ],
          }),
          jsx.jsx('input', {
            type: 'search',
            className: 'dam-search',
            value: query,
            placeholder: t('search'),
            'aria-label': t('search'),
            onChange: (event) => setQuery(event.target.value),
          }),
          selectedIds.length > 0 && jsx.jsxs('div', {
            className: 'dam-toolbar',
            role: 'region',
            'aria-label': `${selectedIds.length} ${t('selected')}`,
            children: [
              jsx.jsx('span', { className: 'dam-selected', children: `${selectedIds.length} ${t('selected')}` }),
              jsx.jsxs('div', {
                className: 'dam-actions',
                children: [
                  jsx.jsx('button', { type: 'button', className: 'dam-btn', disabled: overlapsPending(selectedIds), onClick: () => void runAction('restore', selectedIds), children: t('restore') }),
                  jsx.jsx('button', { type: 'button', className: 'dam-btn', disabled: overlapsPending(selectedIds), onClick: () => void runAction('export', selectedIds), children: t('export') }),
                  jsx.jsx('button', { type: 'button', className: 'dam-btn dam-danger', disabled: overlapsPending(selectedIds), onClick: () => askDelete(selectedIds), children: t('delete') }),
                ],
              }),
            ],
          }),
          visibleIds.length > 0 && jsx.jsx('label', {
            className: 'dam-selected',
            children: jsx.jsxs(React.Fragment, {
              children: [
                jsx.jsx('input', {
                  type: 'checkbox',
                  checked: visibleIds.every((id) => selected.has(id)),
                  disabled: overlapsPending(visibleIds),
                  onChange: (event) => toggleSelection(visibleIds, event.target.checked),
                }),
                ` ${t('selectAll')}`,
              ],
            }),
          }),
          anyPending && jsx.jsx('div', { className: 'dam-pending', role: 'status', children: t('actionPending') }),
          notice !== null && jsx.jsxs('div', {
            className: `dam-notice${notice.kind === 'alert' ? ' dam-error' : ''}`,
            role: notice.kind === 'alert' ? 'alert' : 'status',
            children: [
              jsx.jsx('span', { children: notice.text }),
              notice.retry && jsx.jsx('button', {
                type: 'button',
                className: 'dam-btn',
                onClick: () => void retryRefresh(),
                children: t('retry'),
              }),
            ],
          }),
          (sessions ?? []).length === 0 && jsx.jsx('div', { className: 'dam-status', children: t('empty') }),
          (sessions ?? []).length > 0 && visible.length === 0 && jsx.jsx('div', { className: 'dam-status', children: t('noResults') }),
          ...groups.map((group) => jsx.jsxs('section', {
            className: 'dam-group',
            children: [
              jsx.jsx('h3', { className: 'dam-group-title', children: group.name ?? group.id ?? t('ungrouped') }),
              jsx.jsx('div', {
                className: 'dam-list',
                children: group.sessions.map((session) => {
                  const pending = inFlight.has(session.id)
                  const title = session.title || t('untitled')
                  const metadata = [session.workspaceId, session.id, formatDate(session.createdAt, language)].filter(Boolean).join(' · ')
                  return jsx.jsxs('article', {
                    className: 'dam-row',
                    'aria-busy': pending,
                    children: [
                      jsx.jsx('input', {
                        type: 'checkbox',
                        checked: selected.has(session.id),
                        disabled: pending,
                        'aria-label': `${t('select')}: ${title}`,
                        onChange: (event) => toggleSelection([session.id], event.target.checked),
                      }),
                      jsx.jsxs('div', {
                        className: 'dam-main',
                        children: [
                          jsx.jsx('span', { className: 'dam-row-title', children: title }),
                          jsx.jsx('span', { className: 'dam-meta', children: metadata }),
                        ],
                      }),
                      jsx.jsxs('div', {
                        className: 'dam-row-actions',
                        children: [
                          jsx.jsx('button', { type: 'button', className: 'dam-btn', disabled: pending, onClick: () => void runAction('restore', [session.id]), children: t('restore') }),
                          jsx.jsx('button', { type: 'button', className: 'dam-btn', disabled: pending, onClick: () => void runAction('export', [session.id]), children: t('export') }),
                          jsx.jsx('button', { type: 'button', className: 'dam-btn dam-danger', disabled: pending, onClick: () => askDelete([session.id]), children: t('delete') }),
                        ],
                      }),
                    ],
                  }, session.id)
                }),
              }),
            ],
          }, group.id ?? 'ungrouped')),
          confirmation !== null && jsx.jsx(ConfirmDialog, {
            confirmation,
            t,
            busy: overlapsPending(confirmation.ids),
            onCancel: () => setConfirmation(null),
            onConfirm: () => void runAction('delete', confirmation.ids),
          }),
        ],
      })
    }

    const inject = ['slots', 'locale']

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(SETTINGS_NS, locales), 'dsh-archive-manager: locales')
      ensureStyle()
      ctx.effect(() => () => document.getElementById(STYLE_ID)?.remove(), 'dsh-archive-manager: css')
      const t = ctx.locale.bind(SETTINGS_NS)
      const refreshSidebar = () => {
        try {
          ctx.get?.('sessions')?.refresh?.()
        } catch {
          // The sidebar refresh is optional; archive state is already committed.
        }
      }
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'dsh-archive-manager',
        order: 30,
        label: () => t('nav'),
        locale: SETTINGS_NS,
        inject: () => ({ refreshSidebar }),
      }, ArchivedSessionsSection))
    }

    exports.filterSessions = filterSessions
    exports.groupSessions = groupSessions
    exports.createSelectionState = createSelectionState
    exports.describeDeleteOutcome = describeDeleteOutcome
    exports.mutationNotice = mutationNotice
    exports.publicErrorMessage = publicErrorMessage
    exports.downloadExport = downloadExport
    exports.locales = locales
    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
