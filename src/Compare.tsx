import { saveTextFile } from './editorFiles'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  GitCompareArrows,
  LoaderCircle,
  LockKeyhole,
  Search,
  ShieldCheck,
} from 'lucide-react'
import { call, getName, type Cluster } from './api'
import './compare.css'

type Props = {
  clusterId: string
  clusters: Cluster[]
  namespace: string
  refresh: number
  notify: (m: string, e?: boolean) => void
  onNavigate: (resource: string, name?: string) => void
}
type Obj = Record<string, any>
const kinds = {
  deployments: 'Deployment',
  statefulsets: 'StatefulSet',
  daemonsets: 'DaemonSet',
  services: 'Service',
}
type Kind = keyof typeof kinds
const resources = Object.keys(kinds) as Kind[]
const fields = ['Images', 'Desired', 'Ready', 'Selector', 'Ports', 'Service type'] as const
type Field = (typeof fields)[number]
type Item = { resource: Kind; name: string; namespace: string; values: Partial<Record<Field, string>> }
type Scope = { id: string; namespace: string }
type Collection = { items: Item[]; issue: string }
type Side = { label: string; scope: Scope; data: Record<Kind, Collection> }
type Snapshot = { a: Side; b: Side; readAt: Date; cross: boolean }
const states = ['Changed', 'A only', 'B only', 'Unverified', 'Matching'] as const
type Status = (typeof states)[number]
type Diff = {
  key: string
  resource: Kind
  name: string
  a?: Item
  b?: Item
  status: Status
  changes: Field[]
}
const pageSize = 50
const validNamespace = /^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const number = (v: unknown, fallback: number) =>
  String(Number.isSafeInteger(v) && Number(v) >= 0 ? v : fallback)
const sorted = (v: string[]) => v.sort().join('\n') || '—'

function selectors(source: Obj | undefined, isService: boolean) {
  const labels = isService ? source : source?.matchLabels
  const parts = Object.entries(labels || {}).map(([k, v]) => k + '=' + str(v))
  if (!isService)
    for (const expr of list(source?.matchExpressions)) {
      const values = Array.isArray(expr.values) ? expr.values.map(str).sort().join(',') : ''
      parts.push([str(expr.key), str(expr.operator), values && '(' + values + ')'].filter(Boolean).join(' '))
    }
  return sorted(parts)
}

// Keep only comparison fields. Annotations, pod environment, mounted data and raw
// objects never enter React state or the export.
function summarize(resource: Kind, doc: Obj): Item {
  const name = str(doc.metadata?.name),
    namespace = str(doc.metadata?.namespace)
  if (!name || !namespace) throw new Error('Missing metadata')
  const spec = doc.spec || {},
    status = doc.status || {}
  const values: Item['values'] = { Selector: selectors(spec.selector, resource === 'services') }
  if (resource === 'services') {
    values['Service type'] = spec.type || 'ClusterIP'
    values.Ports = sorted(
      list(spec.ports).map(
        (port) =>
          (port.name ? port.name + ' · ' : '') +
          (port.protocol || 'TCP') +
          ' ' +
          port.port +
          ' → ' +
          (port.targetPort ?? port.port) +
          (port.nodePort ? ' · node ' + port.nodePort : '') +
          (port.appProtocol ? ' · ' + port.appProtocol : ''),
      ),
    )
  } else {
    const pod = spec.template?.spec || {}
    const images: string[] = [],
      ports: string[] = []
    for (const [type, containers] of [
      ['', list(pod.containers)],
      ['init/', list(pod.initContainers)],
    ] as const) {
      for (const c of containers) {
        const container = type + str(c.name)
        images.push(container + ' · ' + str(c.image))
        for (const port of list(c.ports))
          ports.push(
            container +
              ' · ' +
              (port.name ? port.name + ' ' : '') +
              (port.protocol || 'TCP') +
              ' ' +
              port.containerPort,
          )
      }
    }
    values.Images = sorted(images)
    values.Ports = sorted(ports)
    values.Desired =
      resource === 'daemonsets' ? number(status.desiredNumberScheduled, 0) : number(spec.replicas, 1)
    values.Ready = number(resource === 'daemonsets' ? status.numberReady : status.readyReplicas, 0)
  }
  return { resource, namespace, name, values }
}

function problem(error: unknown) {
  const text = error instanceof Error ? error.message : ''
  if (/forbidden|not authorized|permission denied/i.test(text)) return 'list access denied'
  if (/credential|authenticat|unauthorized|expired/i.test(text)) return 'renew local credentials'
  if (/tunnel|ssh/i.test(text)) return 'check the local tunnel'
  if (/timeout|timed out/i.test(text)) return 'request timed out'
  return 'could not load this resource'
}

async function readKind(scope: Scope, resource: Kind, current: () => boolean): Promise<Collection> {
  const items: Item[] = []
  const seen = new Set<string>()
  let cursor = ''
  try {
    // Bound the number of pages even for very large clusters or faulty API servers.
    for (let i = 0; i < 12 && current(); i++) {
      const result = await call(scope.id, 'list', {
        resource,
        namespace: scope.namespace,
        limit: 250,
        ...(cursor ? { continue: cursor } : {}),
      })
      if (!Array.isArray(result?.items)) throw new Error()
      for (const obj of result.items) {
        const item = summarize(resource, obj)
        if (scope.namespace && item.namespace !== scope.namespace) throw new Error('Namespace mismatch')
        items.push(item)
      }
      cursor = str(result.continue)
      if (!cursor && !result.truncated && !result.remainingItemCount) return { items, issue: '' }
      if (!cursor || seen.has(cursor)) break
      seen.add(cursor)
    }
    return { items, issue: 'partial list, narrow the namespace' }
  } catch (e) {
    return { items, issue: problem(e) }
  }
}

async function readSide(scope: Scope, label: string, current: () => boolean): Promise<Side> {
  const data = {} as Record<Kind, Collection>
  for (const pair of [resources.slice(0, 2), resources.slice(2)]) {
    await Promise.all(
      pair.map(async (kind) => {
        data[kind] = await readKind(scope, kind, current)
      }),
    )
  }
  return { label, scope, data }
}

function compare({ a, b, cross }: Snapshot) {
  const rows: Diff[] = []
  for (const resource of resources) {
    const index = (s: Side) =>
      new Map(s.data[resource].items.map((item) => [(cross ? '' : item.namespace + '/') + item.name, item]))
    const left = index(a),
      right = index(b)
    for (const key of new Set([...left.keys(), ...right.keys()])) {
      const x = left.get(key),
        y = right.get(key)
      const changes = x && y ? fields.filter((k) => x.values[k] !== y.values[k]) : []
      const status: Status =
        x && y
          ? changes.length
            ? 'Changed'
            : 'Matching'
          : (x ? b : a).data[resource].issue
            ? 'Unverified'
            : x
              ? 'A only'
              : 'B only'
      rows.push({ key: resource + '/' + key, resource, name: (x || y)!.name, a: x, b: y, changes, status })
    }
  }
  return rows.sort(
    (x, y) => states.indexOf(x.status) - states.indexOf(y.status) || x.key.localeCompare(y.key),
  )
}

// Quote every cell and neutralize formula triggers, including after whitespace.
function csvCell(value: string) {
  const plain = value.replace(/\0/g, '')
  const clean = plain.replace(/[\r\n]+/g, ' | ')
  return (
    '"' +
    (/^[\s\u200B\uFEFF]*[=+@\-＝＋－＠]|^[\t\r\n]/u.test(plain) ? "'" : '') +
    clean.replace(/"/g, '""') +
    '"'
  )
}
function download(snapshot: Snapshot, rows: Diff[]) {
  const labels = [
    'Compared UTC',
    'Status',
    'Kind',
    'Name',
    'Differences',
    ...['A', 'B'].flatMap((side) =>
      ['Cluster', 'Scope', 'List issue', 'Namespace', ...fields].map((field) => side + ' ' + field),
    ),
  ]
  const data = rows.map((row) => [
    snapshot.readAt.toISOString(),
    row.status,
    kinds[row.resource],
    row.name,
    row.changes.join(', '),
    ...(['a', 'b'] as const).flatMap((key) => [
      snapshot[key].label,
      snapshot[key].scope.namespace || 'All namespaces',
      snapshot[key].data[row.resource].issue,
      row[key]?.namespace || '',
      ...fields.map((f) => row[key]?.values[f] || ''),
    ]),
  ])
  const csv = [labels, ...data].map((row) => row.map(csvCell).join(',')).join('\r\n')
  const name = 'cluster-comparison-' + snapshot.readAt.toISOString().slice(0, 10) + '.csv'
  return saveTextFile(name, '\uFEFF' + csv, 'text/csv')
}

function defaults(c?: Cluster, activeNamespace = ''): Scope {
  return {
    id: c?.id || '',
    namespace:
      import.meta.env.MODE === 'vscode'
        ? activeNamespace || (c?.namespace && c.namespace !== 'default' ? c.namespace : '')
        : c?.provider === 'OMK'
          ? c.namespace || 'default'
          : activeNamespace,
  }
}
function contextLabel(c: Cluster, clusters: Cluster[]) {
  const name = getName(c)
  return clusters.some((other) => other.id !== c.id && getName(other) === name)
    ? name + ' · ' + c.context + ' · ' + c.id.slice(0, 6)
    : name
}

function Picker({
  side,
  clusters,
  scope,
  change,
  disabled,
}: {
  side: string
  clusters: Cluster[]
  scope: Scope
  change: (v: Scope) => void
  disabled: boolean
}) {
  const selected = clusters.find((c) => c.id === scope.id)
  const locked = import.meta.env.MODE !== 'vscode' && selected?.provider === 'OMK' && !!selected.namespace
  return (
    <div className="cmp-picker">
      <div className="cmp-cap">
        <strong>{side}</strong>
        {selected ? (
          <span>
            {selected.provider} · {selected.region || 'Local'}
            {selected.environment ? ' · ' + selected.environment : ''}
          </span>
        ) : (
          'Choose a context'
        )}
      </div>
      <label>
        Cluster {side}
        <select
          value={selected?.id || ''}
          disabled={disabled}
          onChange={(e) => change(defaults(clusters.find((c) => c.id === e.target.value)))}
        >
          <option value="">Select a cluster</option>
          {clusters.map((c) => (
            <option key={c.id} value={c.id}>
              {contextLabel(c, clusters)} · {c.provider}
            </option>
          ))}
        </select>
      </label>
      <label>
        Namespace {side}
        {locked && <LockKeyhole aria-label="Fixed by context" />}
        <input
          aria-label={'Namespace ' + side}
          readOnly={locked}
          disabled={disabled || !selected}
          value={scope.namespace}
          placeholder="All namespaces"
          onChange={(e) => change({ ...scope, namespace: e.target.value.trim() })}
        />
      </label>
    </div>
  )
}

function Values({ item, row, detail }: { item?: Item; row: Diff; detail: boolean }) {
  if (!item)
    return <span className="cmp-muted">{row.status === 'Unverified' ? 'Unavailable' : 'Not present'}</span>
  const show = fields.filter(
    (f) =>
      item.values[f] != null &&
      (detail ||
        row.changes.includes(f) ||
        (!row.changes.length && (f === 'Images' || f === 'Ports' || f === 'Service type'))),
  )
  return (
    <div className="cmp-values">
      <span className="cmp-muted">
        {item.namespace}
        {item.values.Ready != null && (
          <b className={item.values.Ready === item.values.Desired ? '' : 'cmp-warn'}>
            {item.values.Ready}/{item.values.Desired} ready
          </b>
        )}
      </span>
      {show.map((f) => (
        <div key={f} className={row.changes.includes(f) ? 'cmp-delta' : ''}>
          <small>{f}</small>
          <code>{item.values[f]}</code>
        </div>
      ))}
    </div>
  )
}

function Results({ snapshot, p }: { snapshot: Snapshot; p: Props }) {
  const [q, setQ] = useState(''),
    [kind, setKind] = useState(''),
    [filter, setFilter] = useState('')
  const [page, setPage] = useState(0),
    [open, setOpen] = useState('')
  const rows = useMemo(() => compare(snapshot), [snapshot])
  const issues = (['a', 'b'] as const).flatMap((k) =>
    resources.flatMap((resource) => {
      const issue = snapshot[k].data[resource].issue
      return issue ? [k.toUpperCase() + ' · ' + kinds[resource] + ' — ' + issue] : []
    }),
  )
  const filtered = useMemo(
    () =>
      rows.filter(
        (row) =>
          (!kind || row.resource === kind) &&
          (!filter || row.status === filter) &&
          [
            row.name,
            row.a?.namespace,
            row.b?.namespace,
            row.a?.values.Images,
            row.b?.values.Images,
            ...row.changes,
          ]
            .join(' ')
            .toLowerCase()
            .includes(q.toLowerCase().trim()),
      ),
    [rows, kind, filter, q],
  )
  const shown = filtered.slice(page * pageSize, (page + 1) * pageSize)
  function view(row: Diff) {
    const active =
      snapshot.a.scope.id === p.clusterId ? row.a : snapshot.b.scope.id === p.clusterId ? row.b : undefined
    if (!active || (p.namespace && active.namespace !== p.namespace)) return null
    const ambiguous =
      !p.namespace &&
      rows.some(
        (other) => other.key !== row.key && other.resource === row.resource && other.name === row.name,
      )
    return (
      !ambiguous && (
        <button className="cmp-link" onClick={() => p.onNavigate(row.resource, row.name)}>
          View object <ArrowUpRight />
        </button>
      )
    )
  }
  return (
    <>
      {issues.length > 0 && (
        <div className="cmp-warning" role="alert">
          <AlertTriangle />
          <div>
            <strong>Incomplete comparison</strong>
            <p>Missing entries from incomplete lists are marked unverified.</p>
            <ul>
              {issues.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      <div className="cmp-stats" aria-label="Comparison status">
        {['', ...states].map((status) => (
          <button
            key={status}
            aria-pressed={filter === status}
            onClick={() => {
              setFilter(status)
              setPage(0)
            }}
          >
            <span>{status || 'All objects'}</span>
            <b>{status ? rows.filter((r) => r.status === status).length : rows.length}</b>
          </button>
        ))}
      </div>
      <section className="cmp-surface">
        <div className="cmp-bar">
          <label className="cmp-search">
            <Search />
            <input
              type="search"
              placeholder="Find object, namespace or image"
              aria-label="Filter comparison"
              value={q}
              onChange={(e) => {
                setQ(e.target.value)
                setPage(0)
              }}
            />
          </label>
          <select
            aria-label="Workload kind"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value)
              setPage(0)
            }}
          >
            <option value="">All kinds</option>
            {resources.map((r) => (
              <option value={r} key={r}>
                {kinds[r]}
              </option>
            ))}
          </select>
          <span className="cmp-muted">
            {filtered.length} of {rows.length} · {snapshot.readAt.toLocaleTimeString()}
          </span>
          <button
            className="cmp-export"
            disabled={!filtered.length}
            onClick={async () => {
              try {
                await download(snapshot, filtered)
              } catch {
                p.notify('Could not export the comparison.', true)
              }
            }}
          >
            <Download />
            Export CSV
          </button>
        </div>
        {!shown.length ? (
          <div className="cmp-empty">
            {rows.length
              ? 'No objects match these filters.'
              : issues.length
                ? 'No objects could be compared. Check the incomplete lists above.'
                : 'No workloads or services in either scope.'}
          </div>
        ) : (
          <div className="cmp-scroll">
            <table>
              <thead>
                <tr>
                  <th>Object</th>
                  <th>Result</th>
                  <th>A · {snapshot.a.label}</th>
                  <th>B · {snapshot.b.label}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.key}>
                    <td>
                      <span className="cmp-muted">{kinds[row.resource]}</span>
                      <button
                        className="cmp-object"
                        aria-expanded={open === row.key}
                        onClick={() => setOpen(open === row.key ? '' : row.key)}
                      >
                        <ChevronRight />
                        {row.name}
                      </button>
                      {open === row.key && view(row)}
                    </td>
                    <td>
                      <span className="cmp-status" data-state={row.status}>
                        {row.status === 'Matching' && <Check />}
                        {row.status}
                      </span>
                      <small className="cmp-muted">{row.changes.join(', ')}</small>
                    </td>
                    <td>
                      <Values row={row} item={row.a} detail={open === row.key} />
                    </td>
                    <td>
                      <Values row={row} item={row.b} detail={open === row.key} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {filtered.length > pageSize && (
          <div className="cmp-pagination">
            <button aria-label="Previous page" disabled={!page} onClick={() => setPage(page - 1)}>
              <ChevronLeft />
            </button>
            {page + 1} / {Math.ceil(filtered.length / pageSize)}
            <button
              aria-label="Next page"
              disabled={(page + 1) * pageSize >= filtered.length}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight />
            </button>
          </div>
        )}
      </section>
    </>
  )
}

function CompareForm(p: Props) {
  const options = p.clusters.filter((c) => c.id !== 'demo')
  const [a, setA] = useState(() =>
    defaults(
      options.find((c) => c.id === p.clusterId),
      p.namespace,
    ),
  )
  const [b, setB] = useState<Scope>(defaults())
  const [cross, setCross] = useState(false)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [busy, setBusy] = useState(false)
  const sequence = useRef(0)
  useEffect(
    () => () => {
      sequence.current++
    },
    [],
  )
  const left = options.find((c) => c.id === a.id),
    right = options.find((c) => c.id === b.id)
  const valid = (v: string) => !v || validNamespace.test(v)
  const problem =
    options.length < 2
      ? 'Add two live cluster contexts to compare workloads.'
      : !left || !right
        ? 'Select two live contexts to compare.'
        : a.id === b.id
          ? 'Select two different contexts.'
          : !valid(a.namespace) || !valid(b.namespace)
            ? 'Enter valid Kubernetes namespaces.'
            : cross && (!a.namespace || !b.namespace)
              ? 'Specify both namespaces to compare across names.'
              : ''
  async function run() {
    if (!left || !right || problem || busy) return
    const id = ++sequence.current
    const current = () => id === sequence.current
    setBusy(true)
    setSnapshot(undefined)
    try {
      const [one, two] = await Promise.all([
        readSide(a, contextLabel(left, options), current),
        readSide(b, contextLabel(right, options), current),
      ])
      if (current()) setSnapshot({ a: one, b: two, readAt: new Date(), cross })
    } catch {
      if (current()) p.notify('Comparison failed. Check both contexts and try again.', true)
    } finally {
      if (current()) setBusy(false)
    }
  }
  function reset() {
    setSnapshot(undefined)
  }
  return (
    <div className="cmp-root">
      <section className="cmp-surface cmp-controls" aria-label="Compare clusters">
        <div className="cmp-pair">
          <Picker
            side="A"
            clusters={options}
            scope={a}
            change={(v) => {
              reset()
              setA(v)
            }}
            disabled={busy}
          />
          <button
            className="cmp-swap"
            aria-label="Swap clusters"
            title="Swap clusters"
            disabled={busy}
            onClick={() => {
              reset()
              setA(b)
              setB(a)
            }}
          >
            <ArrowLeftRight />
          </button>
          <Picker
            side="B"
            clusters={options}
            scope={b}
            change={(v) => {
              reset()
              setB(v)
            }}
            disabled={busy}
          />
        </div>
        <div className="cmp-bar">
          <label className="cmp-toggle">
            <input
              type="checkbox"
              checked={cross}
              disabled={busy}
              onChange={(e) => {
                reset()
                setCross(e.target.checked)
              }}
            />
            Match by kind and name across namespaces
          </label>
          <span className="cmp-muted" role="status">
            {problem || (busy ? 'Reading selected workloads…' : 'Read-only snapshot')}
          </span>
          <button className="cmp-primary" disabled={!!problem || busy} onClick={run}>
            {busy ? <LoaderCircle className="cmp-spin" /> : <GitCompareArrows />}
            {busy ? 'Comparing…' : 'Compare'}
          </button>
        </div>
      </section>
      {snapshot && left && right ? (
        <Results p={p} snapshot={snapshot} />
      ) : (
        <div className="cmp-intro">
          <ShieldCheck />
          <div>
            <strong>Deployments, StatefulSets, DaemonSets and Services</strong>
            <p>
              Compare images, desired and ready counts, selectors and ports. Data loads when you click
              Compare.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}

export default function Compare(p: Props) {
  return <CompareForm key={p.clusterId + '/' + p.namespace} {...p} />
}
