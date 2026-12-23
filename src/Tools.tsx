import { useEffect, useMemo, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  Box,
  Boxes,
  Check,
  CheckCircle2,
  ChevronRight,
  Clipboard,
  FileCode2,
  History,
  ListChecks,
  LoaderCircle,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { parseDocument, stringify } from 'yaml'
import { call } from './api'
import './tools.css'

type Props = {
  page: string
  clusterId: string
  namespace: string
  allowWrites: boolean
  refresh: number
  notify: (message: string, error?: boolean) => void
  onNavigate: (resource: string, name?: string) => void
}
type Row = Record<string, any>
type Remote = { items: Row[]; text: string; loading: boolean; error: string }
const message = (e: unknown) => (e instanceof Error ? e.message : 'The request failed. Please try again.')
const matches = (q: string, ...values: unknown[]) =>
  values.join(' ').toLowerCase().includes(q.trim().toLowerCase())
const initial: Remote = { items: [], text: '', loading: false, error: '' }
const keyOf = (row: Row) => row.namespace + '/' + row.name
const editable = (p: Props) => p.allowWrites && p.clusterId !== 'demo'
const when = (value?: string) => {
  if (!value) return '—'
  const d = new Date(value.replace(/(\d{2}:\d{2}:\d{2})(\.\d+)? ([-+]\d{4}) .+$/, '$1 $3'))
  return Number.isNaN(+d) ? value : d.toLocaleString()
}

function useQuery(p: Props, action: string, params: Row, revision = 0) {
  const [data, setData] = useState<Remote>(initial)
  const encoded = JSON.stringify(params)
  useEffect(() => {
    let active = true
    if (!action) {
      setData(initial)
      return
    }
    setData({ ...initial, loading: true })
    call(p.clusterId, action, JSON.parse(encoded))
      .then((result) => {
        if (active)
          setData({
            ...initial,
            items: Array.isArray(result?.items) ? result.items : [],
            text: result?.text || '',
          })
      })
      .catch((e) => {
        if (active) setData({ ...initial, error: message(e) })
      })
    return () => {
      active = false
    }
  }, [p.clusterId, p.refresh, action, encoded, revision])
  return data
}

function Note({ children, tone = '' }: { children: ReactNode; tone?: 'error' | 'good' | '' }) {
  return (
    <div className={'tools-note ' + tone} role={tone === 'error' ? 'alert' : 'status'}>
      {tone === 'error' ? <AlertCircle /> : tone === 'good' ? <CheckCircle2 /> : <ShieldCheck />}
      <span>{children}</span>
    </div>
  )
}

function Filter({
  value,
  set,
  placeholder,
}: {
  value: string
  set: (v: string) => void
  placeholder: string
}) {
  return (
    <div className="tools-search">
      <Search />
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </div>
  )
}

function Results({
  data,
  count,
  empty,
  children,
  helm,
}: {
  data: Remote
  count: number
  empty: string
  children: ReactNode
  helm?: boolean
}) {
  if (data.loading)
    return (
      <div className="tools-empty" role="status">
        <LoaderCircle className="tools-spin" /> Loading…
      </div>
    )
  if (data.error)
    return (
      <Note tone="error">
        {helm &&
        /helm: not found|helm not found|not installed|ENOENT|could not run helm|could not start helm|helm is unavailable|helm is not available/i.test(
          data.error,
        )
          ? 'Helm is unavailable. Install Helm on this computer and make sure the app can find it on PATH, then refresh.'
          : data.error}
      </Note>
    )
  if (!count)
    return (
      <div className="tools-empty">
        <Box />
        {empty}
      </div>
    )
  return <div className="tools-table-wrap">{children}</div>
}

function Table({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <table className="tools-table">
      <thead>
        <tr>
          {headers.map((h) => (
            <th key={h}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  )
}

function Close({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className="tools-icon" aria-label="Close panel" onClick={onClose}>
      <X />
    </button>
  )
}

function Confirm({
  name,
  label,
  busy,
  danger,
  onConfirm,
}: {
  name: string
  label: string
  busy: boolean
  danger?: boolean
  onConfirm: (confirm: string) => void
}) {
  const [value, set] = useState('')
  return (
    <div className="tools-confirm">
      <label>
        Type <strong>{name || 'the name'}</strong> to confirm
        <input autoComplete="off" value={value} disabled={busy} onChange={(e) => set(e.target.value)} />
      </label>
      <button
        className={danger ? 'tools-danger' : 'tools-primary'}
        type="button"
        disabled={busy || !name || value !== name}
        onClick={() => onConfirm(value)}
      >
        {busy ? <LoaderCircle className="tools-spin" /> : danger ? <Trash2 /> : <Check />} {label}
      </button>
    </div>
  )
}

function Discovery(p: Props) {
  const data = useQuery(p, 'resources', {})
  const [q, setQ] = useState('')
  const [scope, setScope] = useState('')
  const rows = data.items.filter(
    (r) =>
      (!scope || (scope === 'ns') === !!r.namespaced) &&
      matches(q, r.kind, r.group, r.name, r.shortNames?.join(' '), r.verbs?.join(' ')),
  )
  return (
    <section className="tools-panel">
      <div className="tools-bar">
        <Filter value={q} set={setQ} placeholder="Search resources, groups or verbs" />
        <select value={scope} aria-label="Resource scope" onChange={(e) => setScope(e.target.value)}>
          <option value="">All scopes</option>
          <option value="ns">Namespaced</option>
          <option value="cluster">Cluster-wide</option>
        </select>
        <span className="tools-count">{rows.length} resources</span>
      </div>
      <Results data={data} count={rows.length} empty="No matching API resources.">
        <Table headers={['Resource', 'Kind', 'API group', 'Scope', 'Short names', 'Supported verbs']}>
          {rows.map((r) => {
            const resource = [r.name, r.group].filter(Boolean).join('.')
            return (
              <tr key={resource}>
                <td>
                  <button
                    className="tools-link"
                    onClick={() => p.onNavigate(p.clusterId === 'demo' ? r.name : resource)}
                  >
                    {r.name}
                    <ArrowUpRight />
                  </button>
                </td>
                <td>{r.kind}</td>
                <td>{r.group || 'Core'}</td>
                <td>{r.namespaced ? 'Namespace' : 'Cluster'}</td>
                <td>{r.shortNames?.join(', ') || '—'}</td>
                <td className="tools-wrap">{r.verbs?.join(', ') || '—'}</td>
              </tr>
            )
          })}
        </Table>
      </Results>
    </section>
  )
}

function Permissions(p: Props) {
  const [scope, setScope] = useState(p.namespace || 'default')
  const [all, setAll] = useState(false)
  const [verb, setVerb] = useState('get')
  const [resource, setResource] = useState('pods')
  const [name, setName] = useState('')
  const [sub, setSub] = useState('')
  const [result, setResult] = useState<{ text: string; ok: boolean }>()
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [listScope, setListScope] = useState(p.namespace || 'default')
  const data = useQuery(p, 'permissions', { namespace: listScope })
  const lines = data.text
    .trim()
    .split('\n')
    .filter((s, i) => s && (i === 0 || matches(query, s)))
  async function check(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setResult(undefined)
    if (!all) setListScope(scope)
    try {
      const response = await call(p.clusterId, 'canI', {
        verb,
        resource,
        name,
        subresource: sub,
        namespace: all ? '' : scope,
        allNamespaces: all,
      })
      const target = [resource, name, sub].filter(Boolean).join('/')
      setResult({
        ok: response.allowed,
        text:
          (response.allowed ? 'Allowed' : 'Denied') +
          ' · ' +
          verb +
          ' ' +
          target +
          ' · ' +
          (all ? 'all namespaces' : scope),
      })
    } catch (e) {
      setResult({ text: message(e), ok: false })
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <section className="tools-panel tools-pad">
        <h3>
          <ShieldCheck />
          Check access
        </h3>
        <form onSubmit={check} onChange={() => setResult(undefined)}>
          <fieldset disabled={busy} className="tools-grid">
            <label>
              Verb
              <select value={verb} onChange={(e) => setVerb(e.target.value)}>
                {[
                  'get',
                  'list',
                  'watch',
                  'create',
                  'update',
                  'patch',
                  'delete',
                  'deletecollection',
                  'bind',
                  'escalate',
                  'impersonate',
                ].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              Resource
              <input
                value={resource}
                onChange={(e) => setResource(e.target.value)}
                required
                placeholder="deployments.apps"
              />
            </label>
            <label>
              Object name
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional" />
            </label>
            <label>
              Subresource
              <input value={sub} onChange={(e) => setSub(e.target.value)} placeholder="e.g. log" />
            </label>
            <label>
              Namespace
              <input
                value={scope}
                onChange={(e) => setScope(e.target.value)}
                disabled={all}
                required={!all}
              />
            </label>
          </fieldset>
          <div className="tools-actions">
            <label className="tools-toggle">
              <input
                type="checkbox"
                disabled={busy}
                checked={all}
                onChange={(e) => setAll(e.target.checked)}
              />
              All namespaces
            </label>
            <button className="tools-primary" disabled={busy}>
              <ListChecks />
              {busy ? 'Checking…' : 'Check access'}
            </button>
          </div>
        </form>
        {result && <Note tone={result.ok ? 'good' : 'error'}>{result.text}</Note>}
      </section>
      <section className="tools-panel">
        <div className="tools-bar">
          <h3>
            Effective permissions <span className="tools-count">{listScope}</span>
          </h3>
          <Filter value={query} set={setQuery} placeholder="Filter permissions" />
        </div>
        <Results
          data={data}
          count={lines.length > 1 ? lines.length : 0}
          empty="No matching permission rules."
        >
          <pre className="tools-code">{lines.join('\n')}</pre>
        </Results>
      </section>
    </>
  )
}

function Forwards(p: Props) {
  const [revision, setRevision] = useState(0)
  const [open, setOpen] = useState(false)
  const [resource, setResource] = useState('pods')
  const [namespace, setNamespace] = useState(p.namespace || 'default')
  const [name, setName] = useState('')
  const [local, setLocal] = useState('8080')
  const [remote, setRemote] = useState('80')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const data = useQuery(p, 'forwards', {}, revision)
  const rows = data.items.filter((r) => !p.namespace || r.namespace === p.namespace)
  const [lookup, setLookup] = useState(namespace)
  useEffect(() => {
    const timer = window.setTimeout(() => setLookup(namespace), 300)
    return () => window.clearTimeout(timer)
  }, [namespace])
  const list = useQuery(p, open && lookup && namespace === lookup ? 'list' : '', {
    resource,
    namespace: lookup,
    limit: 500,
  })
  const selected = list.items.find((o) => o.metadata?.name === name)
  const spec = selected?.spec?.template?.spec || selected?.spec
  const ports = [
    ...new Set<number>(
      [
        ...(spec?.ports || []).map((v: Row) => v.port),
        ...(spec?.containers || []).flatMap((o: Row) => (o.ports || []).map((v: Row) => v.containerPort)),
      ].filter(Number.isInteger),
    ),
  ]
  async function change(id?: string) {
    setBusy(true)
    setError('')
    try {
      await call(
        p.clusterId,
        id ? 'stopForward' : 'forward',
        id
          ? { id }
          : {
              name,
              namespace,
              resource,
              localPort: Number(local),
              remotePort: Number(remote),
            },
      )
      setRevision((r) => r + 1)
      if (!id) {
        setOpen(false)
        setName('')
      }
      p.notify(id ? 'Port forward stopped.' : 'Listening on 127.0.0.1:' + local)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="tools-panel">
      <div className="tools-bar">
        <h3>
          <ArrowRight />
          Active forwards <span className="tools-count">{rows.length}</span>
        </h3>
        <button
          className="tools-primary"
          disabled={p.clusterId === 'demo' || busy}
          onClick={() => {
            setError('')
            setOpen(!open)
          }}
        >
          {open ? <X /> : <Plus />}
          {open ? 'Cancel' : 'New forward'}
        </button>
      </div>
      {open && (
        <form
          className="tools-inset"
          onSubmit={(e) => {
            e.preventDefault()
            void change()
          }}
        >
          <fieldset className="tools-grid" disabled={busy}>
            <label>
              Resource
              <select
                value={resource}
                onChange={(e) => {
                  setResource(e.target.value)
                  setName('')
                }}
              >
                <option value="pods">Pod</option>
                <option value="services">Service</option>
                <option value="deployments">Deployment</option>
              </select>
            </label>
            <label>
              Namespace
              <input
                required
                readOnly={!!p.namespace}
                value={namespace}
                onChange={(e) => {
                  setNamespace(e.target.value)
                  setName('')
                }}
              />
            </label>
            <label>
              Object name
              <input
                required
                list="tools-targets"
                placeholder="Select or enter a name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <datalist id="tools-targets">
                {list.items.map((o) => (
                  <option key={o.metadata.name} value={o.metadata.name} />
                ))}
              </datalist>
            </label>
            <label>
              Local port
              <input
                required
                type="number"
                min={1024}
                max={65535}
                value={local}
                onChange={(e) => setLocal(e.target.value)}
              />
            </label>
            <label>
              Remote port
              <input
                required
                type="number"
                min={1}
                max={65535}
                list="tools-ports"
                value={remote}
                onChange={(e) => setRemote(e.target.value)}
              />
              <datalist id="tools-ports">
                {ports.map((port) => (
                  <option key={port} value={port} />
                ))}
              </datalist>
            </label>
          </fieldset>
          <div className="tools-actions">
            <span className="tools-count">
              {list.error
                ? 'Enter the target name manually.'
                : 'Only this computer can reach the local port.'}
            </span>
            <button className="tools-primary" disabled={busy || !name}>
              {busy ? 'Starting…' : 'Start forward'}
              <ArrowRight />
            </button>
          </div>
        </form>
      )}
      {error && <Note tone="error">{error}</Note>}
      <Results data={data} count={rows.length} empty="No active port forwards in this scope.">
        <Table headers={['Local address', 'Target', 'Namespace', 'Remote port', 'Action']}>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <button
                  className="tools-link"
                  title="Copy address"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText('127.0.0.1:' + r.localPort)
                      p.notify('Address copied.')
                    } catch {
                      p.notify('Clipboard unavailable. Select and copy the address manually.', true)
                    }
                  }}
                >
                  127.0.0.1:{r.localPort}
                  <Clipboard />
                </button>
              </td>
              <td>
                {r.resource}/{r.name}
              </td>
              <td>{r.namespace}</td>
              <td>{r.remotePort}</td>
              <td>
                <button disabled={busy || p.clusterId === 'demo'} onClick={() => change(r.id)}>
                  <Square />
                  Stop
                </button>
              </td>
            </tr>
          ))}
        </Table>
      </Results>
    </section>
  )
}

type HelmMode = 'Install' | 'Upgrade' | 'History' | 'Values' | 'Rollback' | 'Uninstall'
type HelmView = { mode: HelmMode; row: Row; revision?: number }

function HelmPanel({
  p,
  view,
  set,
  done,
}: {
  p: Props
  view: HelmView
  set: (view?: HelmView) => void
  done: () => void
}) {
  const { mode, row } = view
  const install = mode === 'Install'
  const chartInput = install || mode === 'Upgrade'
  const info = mode === 'History' || mode === 'Values'
  const [name, setName] = useState(install ? '' : row.name)
  const [ns, setNs] = useState(row.namespace || p.namespace || 'default')
  const [chart, setChart] = useState(install ? row.name || '' : '')
  const [version, setVersion] = useState(install ? row.version || '' : '')
  const [values, setValues] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const data = useQuery(p, info ? 'helm' + mode : '', { name, namespace: ns })
  const charts = useQuery(p, chartInput ? 'helmCharts' : '', {})
  const target =
    mode === 'Rollback'
      ? 'revision ' + view.revision
      : chartInput
        ? chart + (version ? ' · ' + version : '')
        : ''
  async function submit(confirm: string) {
    setBusy(true)
    setError('')
    try {
      const response = await call(p.clusterId, 'helm' + mode, {
        name,
        namespace: ns,
        chart,
        version,
        values,
        revision: view.revision,
        confirm,
      })
      p.notify(response.text || 'Release updated.')
      done()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="tools-panel tools-pad">
      <div className="tools-heading">
        <h3>
          <Package />
          {mode}
          {install ? ' chart' : ' · ' + row.name}
          {!install && <span className="tools-count">{ns}</span>}
        </h3>
        {!busy && <Close onClose={() => set()} />}
      </div>
      {info ? (
        <Results
          data={data}
          count={mode === 'History' ? data.items.length : data.text.length}
          empty="No release information available."
          helm
        >
          {mode === 'History' ? (
            <Table headers={['Revision', 'Updated', 'Status', 'Chart', 'Description', 'Action']}>
              {data.items.map((r) => (
                <tr key={r.revision}>
                  <td>{r.revision}</td>
                  <td>{when(r.updated)}</td>
                  <td>{r.status}</td>
                  <td>{r.chart}</td>
                  <td className="tools-wrap">{r.description}</td>
                  <td>
                    {Number(r.revision) === Number(row.revision) ? (
                      'Current'
                    ) : (
                      <button
                        disabled={!editable(p)}
                        onClick={() => set({ row, mode: 'Rollback', revision: Number(r.revision) })}
                      >
                        <Undo2 />
                        Roll back
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <pre className="tools-code">{data.text}</pre>
          )}
        </Results>
      ) : (
        <>
          {chartInput && (
            <fieldset className="tools-stack" disabled={busy}>
              <div className="tools-grid">
                <label>
                  Release
                  <input
                    required
                    maxLength={53}
                    value={name}
                    readOnly={!install}
                    placeholder="my-release"
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label>
                  Namespace
                  <input
                    required
                    value={ns}
                    readOnly={!install || !!p.namespace}
                    onChange={(e) => setNs(e.target.value)}
                  />
                </label>
                <label>
                  Repository chart
                  <input
                    value={chart}
                    list="tools-chart-list"
                    placeholder="repo/chart"
                    onChange={(e) => setChart(e.target.value)}
                  />
                  <datalist id="tools-chart-list">
                    {charts.items.map((r) => (
                      <option key={r.name} value={r.name} />
                    ))}
                  </datalist>
                </label>
                <label>
                  Version
                  <input value={version} placeholder="Latest" onChange={(e) => setVersion(e.target.value)} />
                </label>
              </div>
              <label>
                Values (optional YAML)
                <textarea
                  rows={5}
                  spellCheck={false}
                  value={values}
                  placeholder="Use references for sensitive values."
                  onChange={(e) => setValues(e.target.value)}
                />
              </label>
            </fieldset>
          )}
          {mode === 'Uninstall' ? (
            <Note tone="error">Uninstalling removes resources managed by this release in {ns}.</Note>
          ) : (
            target && (
              <Note>
                {mode} {target} in {ns}.
              </Note>
            )
          )}
          {error && <Note tone="error">{error}</Note>}
          {editable(p) && ns && (!chartInput || chart.trim()) && (
            <Confirm
              key={JSON.stringify([mode, name, ns, chart, version, view.revision, values])}
              name={name}
              label={mode === 'Rollback' ? 'Roll back' : mode}
              busy={busy}
              danger={mode === 'Uninstall'}
              onConfirm={submit}
            />
          )}
        </>
      )}
    </section>
  )
}

function Helm(p: Props) {
  const [charts, setCharts] = useState(false)
  const [q, setQ] = useState('')
  const [view, setView] = useState<HelmView>()
  const [revision, setRevision] = useState(0)
  const data = useQuery(p, charts ? 'helmCharts' : 'helm', charts ? {} : { namespace: p.namespace }, revision)
  const rows = data.items.filter((r) => matches(q, r.name, r.chart, r.status, r.namespace, r.description))
  return (
    <>
      {view && (
        <HelmPanel
          key={view.mode + keyOf(view.row)}
          p={p}
          view={view}
          set={setView}
          done={() => {
            setView(undefined)
            setCharts(false)
            setRevision((v) => v + 1)
            setQ('')
          }}
        />
      )}
      <section className="tools-panel">
        <div className="tools-bar">
          <div className="tools-switch">
            {['Releases', 'Charts'].map((v, i) => (
              <button
                key={v}
                aria-pressed={charts === !!i}
                onClick={() => {
                  setCharts(!!i)
                  setQ('')
                  setView(undefined)
                }}
              >
                {i ? <Boxes /> : <Package />}
                {v}
              </button>
            ))}
          </div>
          <Filter value={q} set={setQ} placeholder={charts ? 'Find a chart' : 'Search releases'} />
          {editable(p) && (
            <button className="tools-primary" onClick={() => setView({ mode: 'Install', row: {} })}>
              <Plus />
              Install chart
            </button>
          )}
        </div>
        <Results
          data={data}
          count={rows.length}
          empty={
            q
              ? 'No matches.'
              : charts
                ? 'No charts in the local Helm repository index. Add a repository with the Helm CLI and refresh.'
                : 'No releases in this scope.'
          }
          helm
        >
          {charts ? (
            <Table headers={['Chart', 'Chart version', 'App version', 'Description', 'Action']}>
              {rows.map((r) => (
                <tr key={r.name}>
                  <td>
                    <strong>{r.name}</strong>
                  </td>
                  <td>{r.version}</td>
                  <td>{r.app_version || '—'}</td>
                  <td className="tools-wrap">{r.description}</td>
                  <td>
                    <button disabled={!editable(p)} onClick={() => setView({ mode: 'Install', row: r })}>
                      <Plus />
                      Install
                    </button>
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Table headers={['Release', 'Namespace', 'Status', 'Chart', 'Revision', 'Updated', 'Actions']}>
              {rows.map((r) => (
                <tr key={keyOf(r)}>
                  <td>
                    <button className="tools-link" onClick={() => setView({ mode: 'History', row: r })}>
                      {r.name}
                      <ChevronRight />
                    </button>
                  </td>
                  <td>{r.namespace}</td>
                  <td>
                    <span
                      className={
                        'tools-tag ' +
                        (r.status === 'deployed' ? 'good' : r.status === 'failed' ? 'error' : '')
                      }
                    >
                      {r.status}
                    </span>
                  </td>
                  <td>{r.chart}</td>
                  <td>{r.revision}</td>
                  <td>{when(r.updated)}</td>
                  <td>
                    <div className="tools-inline">
                      {(['History', 'Values', 'Upgrade', 'Uninstall'] as const).map((mode) => (
                        <button
                          key={mode}
                          aria-label={mode + ' ' + r.name}
                          title={mode}
                          disabled={['Upgrade', 'Uninstall'].includes(mode) && !editable(p)}
                          onClick={() => setView({ mode, row: r })}
                          className="tools-icon"
                        >
                          {mode === 'History' ? (
                            <History />
                          ) : mode === 'Values' ? (
                            <FileCode2 />
                          ) : mode === 'Upgrade' ? (
                            <ArrowUpRight />
                          ) : (
                            <Trash2 />
                          )}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Results>
      </section>
      {!editable(p) && (
        <Note>Read-only connection. History and values are available. Changes require write access.</Note>
      )}
    </>
  )
}

const presets = ['ConfigMap', 'Deployment', 'Service']
function example(kind: string, namespace: string) {
  const labels = { app: 'example' }
  const base = { apiVersion: 'v1', kind, metadata: { name: 'example', namespace: namespace || 'default' } }
  if (kind === 'Deployment')
    return stringify({
      ...base,
      apiVersion: 'apps/v1',
      spec: {
        replicas: 0,
        selector: { matchLabels: labels },
        template: {
          metadata: { labels },
          spec: {
            automountServiceAccountToken: false,
            securityContext: { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } },
            containers: [
              {
                name: 'app',
                image: 'registry.example.invalid/app:1.0.0',
                ports: [{ containerPort: 8080 }],
                resources: {
                  requests: { cpu: '50m', memory: '64Mi' },
                  limits: { cpu: '250m', memory: '128Mi' },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  readOnlyRootFilesystem: true,
                  capabilities: { drop: ['ALL'] },
                },
              },
            ],
          },
        },
      },
    })
  if (kind === 'Service')
    return stringify({
      ...base,
      spec: { type: 'ClusterIP', selector: labels, ports: [{ name: 'http', port: 80, targetPort: 8080 }] },
    })
  return stringify({ ...base, data: { mode: 'example' } })
}

function parseManifest(yaml: string, namespace: string) {
  try {
    if (new TextEncoder().encode(yaml).byteLength > 1024 * 1024)
      throw new Error('Use a document smaller than 1 MiB.')
    const doc = parseDocument(yaml, { prettyErrors: false, uniqueKeys: true, logLevel: 'silent' })
    if (doc.errors.length || doc.warnings.length)
      throw new Error('Check the YAML syntax. Use one document without duplicate keys or custom tags.')
    const obj = doc.toJS({ maxAliasCount: 0 })
    if (
      !obj ||
      ![obj.apiVersion, obj.kind, obj.metadata?.name].every((v) => typeof v === 'string' && v.trim())
    )
      throw new Error('Provide apiVersion, kind and metadata.name.')
    if (obj.kind === 'Secret' || obj.kind === 'Config' || obj.clusters || obj.stringData)
      throw new Error('Secret objects, inline credentials and connection files are not supported.')
    const ns = obj.metadata.namespace || namespace
    if (!ns || typeof ns !== 'string') throw new Error('Set metadata.namespace or select a namespace.')
    if (namespace && ns !== namespace)
      throw new Error('The manifest namespace must match the selected namespace.')
    return { name: String(obj.metadata.name), kind: String(obj.kind), ns, error: '' }
  } catch (e) {
    return { name: '', kind: '', ns: '', error: message(e) }
  }
}

function Create(p: Props) {
  const [preset, setPreset] = useState('ConfigMap')
  const [yaml, setYaml] = useState(() => example('ConfigMap', p.namespace))
  const [validated, setValidated] = useState('')
  const [receipt, setReceipt] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const obj = useMemo(() => parseManifest(yaml, p.namespace), [yaml, p.namespace])
  function edit(value: string) {
    setYaml(value)
    setValidated('')
    setReceipt('')
    setError('')
  }
  function select(next: string) {
    if (
      yaml !== example(preset, p.namespace) &&
      !window.confirm('Replace your edited manifest with the selected example?')
    )
      return
    setPreset(next)
    edit(example(next, p.namespace))
  }
  async function submit(confirm?: string) {
    setBusy(true)
    setError('')
    setReceipt('')
    try {
      if (p.clusterId === 'demo') {
        setReceipt('Valid YAML structure. Connect to a cluster for server validation.')
        return
      }
      const response = await call(p.clusterId, confirm ? 'apply' : 'dryRun', {
        yaml,
        namespace: obj.ns,
        name: obj.name,
        confirm,
      })
      setValidated(confirm ? '' : yaml)
      setReceipt(response.text || (confirm ? 'Resource applied.' : 'Validation completed.'))
      if (confirm) p.notify('Applied ' + obj.kind + ' ' + obj.name + ' in ' + obj.ns + '.')
    } catch (e) {
      setValidated('')
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="tools-panel">
      <div className="tools-bar">
        <h3>
          <FileCode2 />
          Manifest
        </h3>
        <div className="tools-inline">
          <select
            aria-label="YAML preset"
            value={preset}
            disabled={busy}
            onChange={(e) => select(e.target.value)}
          >
            {presets.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          <button disabled={busy} onClick={() => select(preset)}>
            <RefreshCw />
            Reset
          </button>
        </div>
      </div>
      <div className="tools-pad tools-stack">
        <div className="tools-summary">
          <span>
            {obj.kind ? (
              <>
                <strong>
                  {obj.kind} / {obj.name}
                </strong>{' '}
                · {obj.ns}
              </>
            ) : (
              'One namespaced YAML document'
            )}
          </span>
          <span>{yaml.split('\n').length} lines</span>
        </div>
        <textarea
          className="tools-editor"
          value={yaml}
          aria-label="Resource YAML"
          disabled={busy}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          onChange={(e) => edit(e.target.value)}
        />
        {preset === 'Deployment' && yaml.includes('registry.example.invalid') && (
          <Note>
            Replace the example image with your approved image. This preset starts with zero replicas.
          </Note>
        )}
        {obj.error ? (
          <Note tone="error">{obj.error}</Note>
        ) : error ? (
          <Note tone="error">{error}</Note>
        ) : (
          receipt && <Note tone="good">{receipt}</Note>
        )}
        <div className="tools-actions">
          <span className="tools-count">
            {p.clusterId === 'demo'
              ? 'Example mode checks YAML structure locally.'
              : 'A server dry run checks the manifest without saving it.'}
          </span>
          <button className="tools-primary" disabled={busy || !!obj.error} onClick={() => submit()}>
            {busy ? <LoaderCircle className="tools-spin" /> : <ListChecks />}
            {p.clusterId === 'demo' ? 'Check YAML' : 'Dry run'}
          </button>
        </div>
        {editable(p) && validated && validated === yaml && (
          <>
            <Note>
              Applying may create or update {obj.kind} {obj.name} in {obj.ns}.
            </Note>
            <Confirm name={obj.name} label="Apply manifest" busy={busy} onConfirm={submit} />
          </>
        )}
        {!editable(p) && <Note>Read-only connection. Applying manifests requires write access.</Note>}
      </div>
    </section>
  )
}

export default function Tools(p: Props) {
  const Page = (
    { helm: Helm, forwards: Forwards, api: Discovery, permissions: Permissions, create: Create } as Record<
      string,
      typeof Create
    >
  )[p.page]
  return (
    <div className="tools-root">
      {Page && <Page key={[p.clusterId, p.page, p.namespace].join('/')} {...p} />}
    </div>
  )
}
