import { confirmChange, saveTextFile } from './editorFiles'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Box,
  Check,
  ScrollText,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Clipboard,
  Download,
  Expand,
  FileText,
  Filter,
  ListFilter,
  Loader2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Terminal,
  X,
} from 'lucide-react'
import { parse, stringify } from 'yaml'
import { call } from './api'
import ResourceActions, {
  availableActions,
  destructive,
  isTab,
  operations,
  rollout,
  scalable,
  type Action,
  type Tab,
  type Choice,
} from './ResourceActions'
import './resources.css'
const NodePanel = lazy(() => import('./NodePanel'))

type Obj = Record<string, any>
type Props = {
  clusterId: string
  clusterLabel: string
  onNamespace: (namespace: string) => void
  resource: string
  title: string
  namespace: string
  refresh: number
  allowWrites: boolean
  focusName?: string
  onNavigate: (resource: string, name?: string) => void
  notify: (message: string, error?: boolean) => void
}
type Cell = string | number
type Column = { title: string; value: (o: Obj) => Cell; sort?: (o: Obj) => Cell; mono?: boolean }
const namespaced = (kind: string) =>
  ![
    'nodes',
    'namespaces',
    'persistentvolumes',
    'storageclasses',
    'clusterroles',
    'clusterrolebindings',
    'customresourcedefinitions',
    'ingressclasses',
    'priorityclasses',
    'runtimeclasses',
    'volumeattachments',
    'csidrivers',
    'csinodes',
    'apiservices',
    'mutatingwebhookconfigurations',
    'validatingwebhookconfigurations',
    'certificatesigningrequests',
  ].includes(kind)
const resourceByKind: Record<string, string> = {
  Deployment: 'deployments',
  ReplicaSet: 'replicasets',
  StatefulSet: 'statefulsets',
  DaemonSet: 'daemonsets',
  Job: 'jobs',
  CronJob: 'cronjobs',
  Node: 'nodes',
  Pod: 'pods',
  Service: 'services',
  ConfigMap: 'configmaps',
  PersistentVolumeClaim: 'persistentvolumeclaims',
  PersistentVolume: 'persistentvolumes',
  Namespace: 'namespaces',
  Ingress: 'ingresses',
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const masked = (s: string) => /\[REDACTED\]|<redacted>/i.test(s)
const labelFor = (s: string) => (masked(s) ? '[REDACTED]' : s)
const nameOf = (o: Obj): string => labelFor(o.metadata?.name || '')
const nsOf = (o: Obj): string => labelFor(o.metadata?.namespace || '')
const readable = (o: Obj) => Boolean(nameOf(o)) && !masked(nameOf(o)) && !masked(nsOf(o))
const keyOf = (o: Obj) => nsOf(o) + '/' + nameOf(o)
const arr = (v: any): Obj[] => (Array.isArray(v) ? v : [])
const labels = (v: Obj = {}) => Object.entries(v || {}).map(([k, val]) => k + '=' + val)
const created = (o: Obj): string => o.metadata?.creationTimestamp || ''
const lastSeen = (o: Obj): string =>
  o.series?.lastObservedTime || o.lastTimestamp || o.eventTime || created(o)
const time = (v: string) => (v ? new Date(v).toLocaleString() : '—')
const age = (v: string) => {
  if (!v || isNaN(Date.parse(v))) return '—'
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(v)) / 1000))
  if (s < 60) return s + 's'
  if (s < 3600) return Math.floor(s / 60) + 'm'
  if (s < 86400) return Math.floor(s / 3600) + 'h'
  return Math.floor(s / 86400) + 'd'
}
const statuses = (o: Obj) => arr(o.status?.containerStatuses)
const restarts = (o: Obj) =>
  [...statuses(o), ...arr(o.status?.initContainerStatuses)].reduce((n, c) => n + (c.restartCount || 0), 0)
const desired = (o: Obj) => o.status?.desiredNumberScheduled ?? o.spec?.replicas ?? 1
const ready = (o: Obj) => o.status?.numberReady ?? o.status?.readyReplicas ?? 0
const nodeReady = (o: Obj) => arr(o.status?.conditions).find((c) => c.type === 'Ready')?.status
const portText = (o: Obj) =>
  arr(o.spec?.ports)
    .map((p) => p.port + (p.nodePort ? ':' + p.nodePort : '') + '/' + (p.protocol || 'TCP'))
    .join(', ')
const ingress = (o: Obj) =>
  arr(o.status?.loadBalancer?.ingress)
    .map((i) => i.ip || i.hostname)
    .join(', ')
const refText = (o: Obj) => [o?.kind, o?.name].filter(Boolean).join('/')
const objectRef = (o: Obj) => o.involvedObject || o.regarding || {}
const stateFor = (r: string, o: Obj): string => {
  const s = o.status || {}
  if (o.metadata?.deletionTimestamp) return 'Terminating'
  if (r === 'pods') {
    if (['Succeeded', 'Failed'].includes(s.phase)) return s.reason || s.phase
    const init = arr(s.initContainerStatuses).find((c) => c.state?.terminated?.exitCode !== 0 && !c.ready)
    const waiting = statuses(o).find((c) => c.state?.waiting || c.state?.terminated)
    if (init) return 'Init: ' + (init.state?.waiting?.reason || init.state?.terminated?.reason || 'Starting')
    if (waiting) return waiting.state?.waiting?.reason || waiting.state?.terminated?.reason || 'Waiting'
    if (s.phase === 'Running' && statuses(o).some((c) => !c.ready)) return 'Not ready'
    return s.reason || s.phase || 'Unknown'
  }
  if (r === 'nodes')
    return nodeReady(o) !== 'True' ? 'Not ready' : o.spec?.unschedulable ? 'Cordoned' : 'Ready'
  if (scalable.includes(r) || r === 'daemonsets') {
    if (o.spec?.paused) return 'Paused'
    if (arr(s.conditions).some((c) => c.type === 'Progressing' && c.status === 'False')) return 'Stalled'
    if (desired(o) === 0) return 'Scaled down'
    return ready(o) >= desired(o) ? 'Ready' : 'Progressing'
  }
  if (r === 'jobs')
    return (
      arr(s.conditions).find((c) => ['Failed', 'Complete'].includes(c.type) && c.status === 'True')?.type ||
      (o.spec?.suspend ? 'Suspended' : s.active ? 'Running' : 'Pending')
    )
  if (r === 'cronjobs') return o.spec?.suspend ? 'Suspended' : 'Active'
  if (r === 'events') return o.type || 'Normal'
  return s.phase || ''
}
const color = (v: string) =>
  /error|fail|backoff|crash|not ready|unhealthy|evict|stalled|lost|unavailable|unschedulable|oomkilled/i.test(
    v,
  )
    ? 'bad'
    : /^(ready|running|succeeded|completed?|active|bound|available|normal|true)$/i.test(v)
      ? 'good'
      : 'warn'

function Badge({ value }: { value: string }) {
  return (
    <span className={'rb-badge rb-' + color(value)}>
      <i />
      {value}
    </span>
  )
}
function Notice({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return (
    <div role="alert" className="rb-notice">
      <AlertCircle size={16} />
      <span>{children}</span>
      {retry && <button onClick={retry}>Retry</button>}
    </div>
  )
}
function Loading({ children = 'Loading…' }: { children?: ReactNode }) {
  return (
    <div className="rb-empty" role="status">
      <Loader2 className="rb-spin" size={19} />
      {children}
    </div>
  )
}
function useDownload() {
  const [saveError, setSaveError] = useState('')
  async function download(name: string, text: string) {
    setSaveError('')
    try {
      await saveTextFile(name, text)
    } catch {
      setSaveError('Could not save the file. Choose a writable location and try again.')
    }
  }
  return { download, saveError }
}
function resourceUsage(o: Obj | undefined, unit: 'cpu' | 'memory'): number {
  if (!o) return -1
  const entries = o.usage ? [o] : arr(o.containers)
  if (!entries.length || entries.some((e) => !e.usage?.[unit])) return -1
  return (
    entries.reduce((sum, c) => {
      const value = String(c.usage[unit])
      const n = parseFloat(value)
      const scale: Record<string, number> = {
        n: 1e-9,
        u: 1e-6,
        m: 1e-3,
        Ki: 1024,
        Mi: 2 ** 20,
        Gi: 2 ** 30,
        Ti: 2 ** 40,
        k: 1e3,
        M: 1e6,
        G: 1e9,
      }
      return sum + n * (scale[value.replace(/^[\d.+-]+/, '')] ?? 1)
    }, 0) * (unit === 'cpu' ? 1000 : 1 / 2 ** 20)
  )
}
function columns(r: string, all: boolean, metrics: Map<string, Obj>) {
  const list: Column[] = []
  const add = (title: string, value: Column['value'], sort?: Column['sort'], mono = false) =>
    list.push({ title, value, sort, mono })
  if (r === 'events') {
    add('Object', (o) => refText(objectRef(o)))
  } else add('Name', nameOf)
  if (all && namespaced(r)) add('Namespace', nsOf)
  const status = () => add('Status', (o) => stateFor(r, o))
  const usage = (u: 'cpu' | 'memory', title: string) => {
    if (!metrics.size) return
    const value = (o: Obj) => resourceUsage(metrics.get(keyOf(o)), u)
    add(title, (o) => (value(o) < 0 ? '—' : Math.round(value(o)) + (u === 'cpu' ? 'm' : ' Mi')), value, true)
  }
  switch (r) {
    case 'pods':
      status()
      add('Ready', (o) => statuses(o).filter((c) => c.ready).length + '/' + arr(o.spec?.containers).length)
      add('Restarts', restarts)
      usage('cpu', 'CPU')
      usage('memory', 'Memory')
      add('Node', (o) => o.spec?.nodeName)
      add('Pod IP', (o) => o.status?.podIP, undefined, true)
      break
    case 'nodes':
      status()
      add(
        'Roles',
        (o) =>
          Object.keys(o.metadata?.labels || {})
            .filter((k) => k.startsWith('node-role.kubernetes.io/'))
            .map((k) => k.split('/')[1])
            .join(', ') || 'worker',
      )
      usage('cpu', 'CPU')
      usage('memory', 'Memory')
      add(
        'Internal IP',
        (o) => arr(o.status?.addresses).find((a) => a.type === 'InternalIP')?.address,
        undefined,
        true,
      )
      add('Kubelet', (o) => o.status?.nodeInfo?.kubeletVersion)
      break
    case 'deployments':
    case 'replicasets':
    case 'replicationcontrollers':
    case 'statefulsets':
    case 'daemonsets':
      status()
      add('Ready', (o) => ready(o) + '/' + desired(o), ready)
      if (r !== 'replicasets' && r !== 'replicationcontrollers')
        add('Up to date', (o) => o.status?.updatedNumberScheduled ?? o.status?.updatedReplicas ?? 0)
      add('Available', (o) => o.status?.numberAvailable ?? o.status?.availableReplicas ?? 0)
      add('Images', (o) =>
        arr(o.spec?.template?.spec?.containers)
          .map((c) => c.image)
          .join(', '),
      )
      break
    case 'services':
      add('Type', (o) => o.spec?.type)
      add('Cluster IP', (o) => o.spec?.clusterIP, undefined, true)
      add('External IP', (o) => ingress(o) || o.spec?.externalName || o.spec?.externalIPs?.join(', '))
      add('Ports', portText)
      break
    case 'ingresses':
      add(
        'Class',
        (o) => o.spec?.ingressClassName || o.metadata?.annotations?.['kubernetes.io/ingress.class'],
      )
      add('Hosts', (o) =>
        arr(o.spec?.rules)
          .map((h) => h.host || '*')
          .join(', '),
      )
      add('Address', ingress)
      add('TLS', (o) => (o.spec?.tls?.length ? 'Yes' : 'No'))
      break
    case 'events':
      status()
      add('Reason', (o) => o.reason)
      add('Message', (o) => o.message || o.note)
      add('Count', (o) => o.series?.count || o.count || 1)
      add('Last seen', (o) => age(lastSeen(o)), lastSeen)
      return list
    case 'jobs':
      status()
      add('Completions', (o) => (o.status?.succeeded || 0) + '/' + (o.spec?.completions ?? 1))
      add('Active', (o) => o.status?.active || 0)
      add('Failed', (o) => o.status?.failed || 0)
      break
    case 'cronjobs':
      status()
      add('Schedule', (o) => o.spec?.schedule, undefined, true)
      add('Active', (o) => arr(o.status?.active).length)
      add(
        'Last scheduled',
        (o) => age(o.status?.lastScheduleTime),
        (o) => o.status?.lastScheduleTime,
      )
      break
    case 'namespaces':
      status()
      add('Labels', (o) => labels(o.metadata?.labels).join(', '))
      break
    case 'secrets':
      add('Type', (o) => o.type)
      add('Keys', (o) => Object.keys(o.data || {}).length)
      break
    case 'configmaps':
      add('Keys', (o) => [...Object.keys(o.data || {}), ...Object.keys(o.binaryData || {})].join(', '))
      break
    case 'persistentvolumes':
    case 'persistentvolumeclaims':
      status()
      add('Capacity', (o) => (o.status?.capacity || o.spec?.capacity || o.spec?.resources?.requests)?.storage)
      add('Access modes', (o) => o.spec?.accessModes?.join(', '))
      add('Storage class', (o) => o.spec?.storageClassName)
      if (r === 'persistentvolumes') add('Claim', (o) => o.spec?.claimRef?.name)
      else add('Volume', (o) => o.spec?.volumeName)
      break
    case 'storageclasses':
      add('Provisioner', (o) => o.provisioner)
      add('Reclaim policy', (o) => o.reclaimPolicy)
      add('Binding', (o) => o.volumeBindingMode)
      break
    case 'horizontalpodautoscalers':
      add('Target', (o) => refText(o.spec?.scaleTargetRef))
      add('Minimum', (o) => o.spec?.minReplicas ?? 1)
      add('Maximum', (o) => o.spec?.maxReplicas)
      add('Current', (o) => o.status?.currentReplicas ?? 0)
      break
    case 'rolebindings':
    case 'clusterrolebindings':
      add('Role', (o) => refText(o.roleRef))
      add('Subjects', (o) => arr(o.subjects).map(refText).join(', '))
      break
    case 'roles':
    case 'clusterroles':
      add('Rules', (o) => arr(o.rules).length)
      break
    case 'customresourcedefinitions':
      add('Group', (o) => o.spec?.group)
      add('Scope', (o) => o.spec?.scope)
      add('Versions', (o) =>
        arr(o.spec?.versions)
          .map((v) => v.name)
          .join(', '),
      )
      break
    case 'networkpolicies':
      add('Pod selector', (o) => labels(o.spec?.podSelector?.matchLabels).join(', ') || 'All pods')
      add('Types', (o) => o.spec?.policyTypes?.join(', '))
      break
    case 'endpoints':
      add('Addresses', (o) =>
        arr(o.subsets)
          .flatMap((s) => arr(s.addresses).map((a) => a.ip))
          .join(', '),
      )
      break
    case 'serviceaccounts':
      add('Secrets', (o) => arr(o.secrets).length)
      add('Image pull secrets', (o) => arr(o.imagePullSecrets).length)
      break
    default:
      add('Labels', (o) => labels(o.metadata?.labels).join(', '))
      add('API version', (o) => o.apiVersion)
  }
  add(
    'Age',
    (o) => age(created(o)),
    (o) => -Date.parse(created(o)),
  )
  return list
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const pageSize = 100
export default function ResourceBrowser(props: Props) {
  // Preserve the status filter when narrowing a pod search, but discard rows and open dialogs.
  const [state, setState] = useState('')
  return (
    <BrowserView
      key={[props.clusterId, props.resource, props.namespace].join(':')}
      {...props}
      state={state}
      setState={setState}
    />
  )
}
function BrowserView(props: Props & { state: string; setState: (v: string) => void }) {
  const { resource, namespace, clusterId, refresh, focusName, title, notify } = props
  const r = resource.split('.')[0]
  const scope = namespaced(r) && !['*', 'All namespaces'].includes(namespace) ? namespace : ''
  const [items, setItems] = useState<Obj[]>([])
  const [metrics, setMetrics] = useState<Map<string, Obj>>(new Map())
  const [truncated, setTruncated] = useState(false)
  const [next, setNext] = useState('')
  const [loadingMore, setLoadingMore] = useState(false)
  const generation = useRef(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const { state, setState } = props
  const [expanded, setExpanded] = useState(false)
  const [selector, setSelector] = useState('')
  const [draft, setDraft] = useState('')
  const [sort, setSort] = useState({ title: r === 'events' ? 'Last seen' : 'Name', asc: r !== 'events' })
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<Obj>()
  const [shortcut, setShortcut] = useState<Choice>('Overview')
  const [revision, setRevision] = useState(0)
  const focus = useRef('')
  const input = useRef<HTMLInputElement>(null)
  const reload = () => setRevision((v) => v + 1)
  const loadMore = async () => {
    const id = generation.current
    setLoadingMore(true)
    try {
      const data = await call(clusterId, 'list', {
        resource,
        namespace: scope || undefined,
        selector: selector || undefined,
        limit: 2000,
        continue: next,
      })
      if (id !== generation.current) return
      setItems((old) => [...old, ...arr(data.items)])
      setNext(data.continue || '')
      setTruncated(Boolean(data.truncated))
    } catch (e) {
      if (id === generation.current) notify(message(e), true)
    } finally {
      if (id === generation.current) setLoadingMore(false)
    }
  }
  useEffect(() => {
    let active = true
    generation.current += 1
    setLoadingMore(false)
    setNext('')
    setBusy(true)
    setError('')
    call(clusterId, 'list', {
      resource,
      namespace: scope || undefined,
      selector: selector || undefined,
      limit: 2000,
    })
      .then((data) => {
        if (!active) return
        setItems(arr(data.items))
        setNext(data.continue || '')
        setTruncated(Boolean(data.truncated))
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    if (r === 'nodes' || r === 'pods') {
      call(clusterId, 'metrics', { namespace: scope || undefined })
        .then((data) => {
          if (active) setMetrics(new Map(arr(data[r]).map((item) => [keyOf(item), item])))
        })
        .catch(() => {
          if (active) setMetrics(new Map())
        })
    }
    return () => {
      active = false
    }
  }, [clusterId, resource, scope, selector, refresh, revision, r])
  useEffect(() => {
    if (!focusName) {
      focus.current = ''
      return
    }
    if (busy || focus.current === focusName) return
    focus.current = focusName
    const matches = items.filter((o) => nameOf(o) === focusName || keyOf(o) === focusName)
    if (matches.length === 1 && readable(matches[0])) setSelected(matches[0])
    else {
      setFilter(focusName)
      if (!matches.length) notify('Could not locate ' + focusName + ' in this scope.', true)
    }
  }, [items, busy, focusName, notify])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        !selected &&
        e.key === '/' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !(e.target as Element)?.closest('input, textarea, select, [contenteditable]')
      ) {
        e.preventDefault()
        input.current?.focus()
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [selected])
  const cols = useMemo(() => columns(r, !scope, metrics), [r, scope, metrics])
  const states = useMemo(
    () => [...new Set(items.map((o) => stateFor(r, o)).filter(Boolean))].sort(),
    [items, r],
  )
  const shown = useMemo(() => {
    const terms = filter.toLowerCase().trim().split(/\s+/).filter(Boolean)
    const column = cols.find((c) => c.title === sort.title) || cols[0]
    const sortValue = column.sort || column.value
    return items
      .filter((o) => {
        if (state && stateFor(r, o) !== state) return false
        if (!terms.length) return true
        const hay = [keyOf(o), ...labels(o.metadata?.labels), ...cols.map((c) => c.value(o))]
          .join(' ')
          .toLowerCase()
        return terms.every((t) => hay.includes(t))
      })
      .map((o) => ({ o, value: sortValue(o) }))
      .sort((a, b) => {
        const result =
          typeof a.value === 'number' && typeof b.value === 'number'
            ? a.value - b.value
            : collator.compare(String(a.value ?? ''), String(b.value ?? ''))
        return (sort.asc ? result : -result) || collator.compare(keyOf(a.o), keyOf(b.o))
      })
      .map((e) => e.o)
  }, [items, filter, state, cols, sort, r])
  const current = Math.max(0, Math.min(page, Math.ceil(shown.length / pageSize) - 1))
  const start = current * pageSize
  const reset = () => {
    setFilter('')
    setState('')
    setSelector('')
    setDraft('')
    setPage(0)
  }
  const hasFilters = Boolean(filter || state || selector)
  const copyName = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      notify('Copied resource name')
    } catch {
      notify('Could not access the clipboard.', true)
    }
  }
  const inspect = (o: Obj, choice: Choice = 'Overview') => {
    if (!readable(o)) {
      notify('The name or namespace is unavailable. This object cannot be opened safely.', true)
      return
    }
    setShortcut(choice)
    setSelected(o)
  }
  return (
    <section className="rb-root" aria-label={title}>
      <div className="rb-tools">
        <label className="rb-search">
          <Search size={15} />
          <input
            ref={input}
            type="text"
            aria-label={'Search ' + title}
            value={filter}
            placeholder="Search names, labels, or values"
            onChange={(e) => {
              setFilter(e.target.value)
              setPage(0)
            }}
          />
          {filter ? (
            <button className="rb-icon" aria-label="Clear search" onClick={() => setFilter('')}>
              <X size={14} />
            </button>
          ) : (
            <kbd>/</kbd>
          )}
        </label>
        {(states.length > 0 || state) && (
          <label className="rb-select">
            <ListFilter size={14} />
            <select
              value={state}
              aria-label="Filter by status"
              onChange={(e) => {
                setState(e.target.value)
                setPage(0)
              }}
            >
              <option value="">All statuses</option>
              {[...new Set([...states, state])].filter(Boolean).map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
        )}
        <button
          className={expanded || selector ? 'rb-active' : ''}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <Filter size={14} />
          Labels{selector && <i className="rb-indicator" />}
        </button>
        <span className="rb-count" aria-live="polite">
          {busy && <Loader2 size={13} className="rb-spin" />}
          {!namespaced(r) && <span className="rb-ns">Cluster-wide</span>}
          {hasFilters ? shown.length + ' of ' : ''}
          {items.length.toLocaleString()}
          {truncated ? '+' : ''} {items.length === 1 ? 'item' : 'items'}
        </span>
      </div>
      {expanded && (
        <form
          className="rb-filters"
          onSubmit={(e) => {
            e.preventDefault()
            setPage(0)
            setSelector(draft.trim())
          }}
        >
          <label htmlFor="rb-selector">Label selector</label>
          <input
            id="rb-selector"
            value={draft}
            placeholder="app=web,environment in (prod,qa)"
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="rb-primary">
            Filter
          </button>
          <button
            type="button"
            onClick={() => {
              setSelector('')
              setDraft('')
              setExpanded(false)
            }}
          >
            Clear
          </button>
        </form>
      )}
      {selector && !expanded && (
        <button
          className="rb-tag"
          onClick={() => {
            setSelector('')
            setDraft('')
          }}
        >
          {selector}
          <X size={13} />
        </button>
      )}
      {error && (
        <Notice retry={reload}>
          {error}
          {items.length ? ' Showing the previous results.' : ''}
        </Notice>
      )}
      {truncated && (
        <div className="rb-inline rb-hint">
          Showing the first {items.length.toLocaleString()} items.
          {next ? (
            <button disabled={busy || loadingMore} onClick={loadMore}>
              {loadingMore && <Loader2 className="rb-spin" size={13} />}Load more
            </button>
          ) : (
            ' Narrow the namespace or use a label selector to see a smaller set.'
          )}
        </div>
      )}
      <div className="rb-frame">
        <div className="rb-scroll">
          <table aria-label={title} aria-busy={busy}>
            <thead>
              <tr>
                {cols.map((col) => {
                  const sorted = col.title === sort.title
                  const Icon = sorted ? (sort.asc ? ArrowUp : ArrowDown) : ChevronsUpDown
                  return (
                    <th key={col.title} aria-sort={sorted ? (sort.asc ? 'ascending' : 'descending') : 'none'}>
                      <button
                        onClick={() => {
                          setSort({ title: col.title, asc: sorted ? !sort.asc : true })
                          setPage(0)
                        }}
                      >
                        {col.title}
                        <Icon size={13} />
                      </button>
                    </th>
                  )
                })}
                <th className="rb-ops-cell">Actions</th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(start, start + pageSize).map((o) => (
                <tr
                  key={o.metadata?.uid || keyOf(o)}
                  className={selected && keyOf(selected) === keyOf(o) ? 'rb-selected' : ''}
                  onClick={() => inspect(o)}
                >
                  {cols.map((c, index) => {
                    const value = c.value(o) ?? ''
                    const label = labelFor(String(value || (value === 0 ? 0 : '—')))
                    return (
                      <td
                        key={c.title}
                        title={c.title === 'Age' ? time(created(o)) : label}
                        className={c.mono ? 'rb-mono' : ''}
                      >
                        {index === 0 ? (
                          <button
                            className="rb-link rb-name"
                            onClick={(e) => {
                              e.stopPropagation()
                              inspect(o)
                            }}
                          >
                            {label}
                          </button>
                        ) : c.title === 'Status' ? (
                          <Badge value={label} />
                        ) : c.title === 'Namespace' ? (
                          <button
                            className="rb-ns rb-scope-link"
                            disabled={!readable(o) || !nsOf(o)}
                            title={'Filter by namespace ' + label}
                            aria-label={'Filter by namespace ' + label}
                            onClick={(e) => {
                              e.stopPropagation()
                              props.onNamespace(nsOf(o))
                            }}
                          >
                            {label}
                          </button>
                        ) : (
                          label
                        )}
                      </td>
                    )
                  })}
                  <td className="rb-ops-cell">
                    <div>
                      {r === 'nodes' && (
                        <button
                          className="rb-icon rb-node-connect"
                          disabled={!readable(o)}
                          aria-label={'Connect to ' + nameOf(o)}
                          title="Connect to node"
                          onClick={(e) => {
                            e.stopPropagation()
                            inspect(o, 'Connect')
                          }}
                        >
                          <Terminal size={15} />
                        </button>
                      )}
                      {(r === 'pods' || r === 'nodes') && (
                        <button
                          className="rb-icon rb-log-link"
                          disabled={!readable(o)}
                          aria-label={'Logs for ' + nameOf(o)}
                          title="View logs"
                          onClick={(e) => {
                            e.stopPropagation()
                            inspect(o, r === 'nodes' ? 'Node logs' : 'Logs')
                          }}
                        >
                          <ScrollText size={15} />
                        </button>
                      )}
                      {r === 'namespaces' && (
                        <button
                          className="rb-link rb-view-pods"
                          disabled={!readable(o)}
                          aria-label={'View pods in ' + nameOf(o)}
                          onClick={(e) => {
                            e.stopPropagation()
                            props.onNamespace(nameOf(o))
                          }}
                        >
                          View pods
                        </button>
                      )}
                      <ResourceActions
                        obj={o}
                        kind={r}
                        readOnly={!props.allowWrites}
                        sample={clusterId === 'demo'}
                        disabled={!readable(o)}
                        onSelect={(choice) => inspect(o, choice)}
                        onCopy={copyName}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length &&
            (busy ? (
              <Loading />
            ) : (
              !error && (
                <div className="rb-empty">
                  <Box size={24} />
                  <strong>
                    {hasFilters ? 'No matching resources' : 'No ' + title.toLowerCase() + ' found'}
                  </strong>
                  {hasFilters ? (
                    <button onClick={reset}>Clear filters</button>
                  ) : (
                    <span>Try a different namespace or refresh the list.</span>
                  )}
                </div>
              )
            ))}
        </div>
        {shown.length > pageSize && (
          <div className="rb-pagination">
            <span>
              {start + 1}–{Math.min(start + pageSize, shown.length)} of {shown.length.toLocaleString()}
            </span>
            <button aria-label="Previous page" disabled={!current} onClick={() => setPage(current - 1)}>
              <ChevronLeft size={15} />
            </button>
            <button
              aria-label="Next page"
              disabled={start + pageSize >= shown.length}
              onClick={() => setPage(current + 1)}
            >
              <ChevronRight size={15} />
            </button>
          </div>
        )}
      </div>
      {selected && (
        <Inspector
          key={keyOf(selected)}
          {...props}
          initial={selected}
          shortcut={shortcut}
          reload={reload}
          close={() => {
            setSelected(undefined)
            setShortcut('Overview')
          }}
        />
      )}
    </section>
  )
}

type DiffCell = { n: number; value: string }
type DiffLine = { before?: DiffCell; after?: DiffCell; same?: boolean; gap?: number }

// Trim common edges before alignment. Bound both the comparison matrix and rendered rows.
function compareYaml(original: string, draft: string) {
  const unavailable = {
    lines: [] as DiffLine[],
    added: 0,
    removed: 0,
    coarse: false,
    hidden: 0,
    tooLarge: true,
  }
  if (original.length + draft.length > 2 * 1024 * 1024) return unavailable
  const a = original.split('\n', 8193),
    b = draft.split('\n', 8193)
  if (a.length > 8192 || b.length > 8192) return unavailable
  let first = 0,
    endA = a.length,
    endB = b.length
  while (first < endA && first < endB && a[first] === b[first]) first++
  if (first === endA && first === endB) return { ...unavailable, tooLarge: false }
  while (endA > first && endB > first && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const width = endB - first + 1
  const size = (endA - first + 1) * width
  const coarse = size > 400_000
  const map = new Uint16Array(coarse ? 0 : size)
  const at = (i: number, j: number) => (i - first) * width + j - first
  if (!coarse) {
    for (let i = endA - 1; i >= first; --i) {
      for (let j = endB - 1; j >= first; --j) {
        map[at(i, j)] =
          a[i] === b[j] ? 1 + map[at(i + 1, j + 1)] : Math.max(map[at(i + 1, j)], map[at(i, j + 1)])
      }
    }
  }
  const lines: DiffLine[] = []
  let added = 0,
    removed = 0,
    hidden = 0
  const push = (row: DiffLine) => {
    if (lines.length < 400) lines.push(row)
    else hidden++
  }
  const cell = (list: string[], i: number) => ({ n: i + 1, value: list[i] })
  const context = (i: number, j: number, n: number, leading: boolean, trailing: boolean) => {
    const start = leading ? 0 : Math.min(3, n)
    const end = trailing ? n : Math.max(n - 3, start)
    for (let k = 0; k < n; ++k) {
      if (k === start && end > start) {
        push({ gap: end - start })
        k = end - 1
        continue
      }
      push({ same: true, before: cell(a, i + k), after: cell(b, j + k) })
    }
  }
  context(0, 0, first, true, false)
  let i = first,
    j = first
  while (i < endA || j < endB) {
    const x = i,
      y = j
    if (i < endA && j < endB && a[i] === b[j]) {
      while (i < endA && j < endB && a[i] === b[j]) {
        i++
        j++
      }
      context(x, y, i - x, false, false)
      continue
    }
    while (i < endA || j < endB) {
      if (i < endA && j < endB && a[i] === b[j]) break
      if (coarse) {
        if (i < endA) i++
        if (j < endB) j++
      } else if (j === endB || (i < endA && map[at(i + 1, j)] >= map[at(i, j + 1)])) i++
      else j++
    }
    removed += i - x
    added += j - y
    for (let k = 0; k < Math.max(i - x, j - y); k++) {
      push({ before: x + k < i ? cell(a, x + k) : undefined, after: y + k < j ? cell(b, y + k) : undefined })
    }
  }
  context(endA, endB, a.length - endA, false, true)
  return { lines, added, removed, coarse, hidden, tooLarge: false }
}

function YamlComparison({ original, draft }: { original: string; draft: string }) {
  const diff = useMemo(() => compareYaml(original, draft), [original, draft])
  if (diff.tooLarge)
    return (
      <Notice>
        Comparison is limited to 8,192 lines per version and 2 MiB combined. Review the complete draft in the
        editor.
      </Notice>
    )
  if (!diff.lines.length)
    return (
      <div className="rb-empty">
        <Check size={17} />
        No changes to preview.
      </div>
    )
  return (
    <div className="rb-comparison">
      {diff.coarse && (
        <p className="rb-hint">
          Large change. Lines in the changed section are aligned by position, so moved lines may appear as
          edits.
        </p>
      )}
      <div className="rb-diff" tabIndex={0} role="region" aria-label="Local YAML comparison">
        <div className="rb-diff-head">
          <span>
            Before <b>−{diff.removed}</b>
          </span>
          <span>
            After <b>+{diff.added}</b>
          </span>
        </div>
        {diff.lines.map((row, index) =>
          row.gap ? (
            <div key={index} className="rb-gap">
              {row.gap} unchanged {row.gap === 1 ? 'line' : 'lines'}
            </div>
          ) : (
            <div className="rb-diff-row" key={index}>
              {([row.before, row.after] as const).map((c, side) => (
                <div
                  key={side}
                  className={!c ? 'rb-blank' : row.same ? '' : side ? 'rb-added' : 'rb-removed'}
                >
                  {c && (
                    <>
                      <span>{c.n}</span>
                      <i>{!row.same && (side ? '+' : '−')}</i>
                      <code>{c.value || ' '}</code>
                    </>
                  )}
                </div>
              ))}
            </div>
          ),
        )}
        {diff.hidden > 0 && (
          <div className="rb-gap">Preview capped at 400 rows. Review the rest in the editor.</div>
        )}
      </div>
      <p className="rb-hint">
        Compares the original editable manifest with this draft. Status and server-managed metadata are
        excluded.
      </p>
    </div>
  )
}

type InspectorProps = Props & { shortcut: Choice; initial: Obj; reload: () => void; close: () => void }
function Inspector(props: InspectorProps) {
  const { download, saveError } = useDownload()
  const { initial, clusterId, resource, refresh, allowWrites, notify, close, reload, onNavigate } = props
  const r = resource.split('.')[0]
  const name = nameOf(initial)
  const namespace = nsOf(initial)
  const target = useMemo(
    () => ({ resource, name, namespace: namespace || undefined }),
    [resource, name, namespace],
  )
  const [obj, setObj] = useState(initial)
  const [tab, setTab] = useState<Tab>(isTab(props.shortcut) ? props.shortcut : 'Overview')
  const pendingShortcut = useRef<Action | undefined>(isTab(props.shortcut) ? undefined : props.shortcut)
  const [verified, setVerified] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [version, setVersion] = useState(0)
  const [wide, setWide] = useState(false)
  const [action, setAction] = useState<Action>()
  const [working, setWorking] = useState(false)
  const [failure, setFailure] = useState('')
  const [result, setResult] = useState('')
  const [tunnelId, setTunnelId] = useState('')
  const [confirmed, setConfirmed] = useState('')
  const [amount, setAmount] = useState('')
  const [local, setLocal] = useState('')
  const [remote, setRemote] = useState('')
  const [edit, setEdit] = useState<string>()
  const [original, setOriginal] = useState('')
  const [editVersion, setEditVersion] = useState<string>()
  const [comparing, setComparing] = useState(false)
  const [checked, setChecked] = useState('')
  const [preview, setPreview] = useState('')
  const [command, setCommand] = useState('')
  const [execResult, setExecResult] = useState('')
  const [container, setContainer] = useState('')
  const dialog = useRef<HTMLDivElement>(null)
  const dirty = edit !== undefined
  const changed = dirty && edit !== original
  const stale = dirty && obj.metadata?.resourceVersion !== editVersion
  const isPod = r === 'pods'
  const tabs: Tab[] = ['Overview']
  if (isPod) tabs.push('Logs')
  if (r === 'nodes') tabs.push('Pods', 'Node logs', 'Connect')
  if (r !== 'events') tabs.push('Events')
  tabs.push('YAML', 'Describe')
  if (rollout.includes(r)) tabs.push('Rollout')
  if (isPod && allowWrites) tabs.push('Exec')
  const containers = arr(obj.spec?.containers)
  const allContainers = [
    ...containers,
    ...arr(obj.spec?.initContainers),
    ...arr(obj.spec?.ephemeralContainers),
  ]
  const targetContainer = container || containers[0]?.name || ''
  const yaml = useMemo(() => {
    const safe: Obj = { ...obj, metadata: { ...obj.metadata } }
    delete safe.metadata.managedFields
    if (['secrets', 'configmaps'].includes(r) || ['Secret', 'ConfigMap'].includes(obj.kind)) {
      for (const field of ['data', 'stringData', 'binaryData'])
        if (safe[field]) {
          safe[field] =
            typeof safe[field] === 'object'
              ? Object.fromEntries(Object.keys(safe[field]).map((k) => [k, '[REDACTED]']))
              : '[REDACTED]'
        }
      delete safe.metadata.annotations
    }
    return stringify(safe, { lineWidth: 0 })
  }, [obj, r])
  const protectedYaml =
    ['secrets', 'configmaps'].includes(r) || ['Secret', 'ConfigMap'].includes(obj.kind) || masked(yaml)
  const eligible =
    [
      'Pod',
      'Service',
      'ConfigMap',
      'PersistentVolumeClaim',
      'ReplicationController',
      'ResourceQuota',
      'LimitRange',
      'Deployment',
      'StatefulSet',
      'DaemonSet',
      'ReplicaSet',
      'Job',
      'CronJob',
      'Ingress',
      'NetworkPolicy',
      'HorizontalPodAutoscaler',
      'PodDisruptionBudget',
    ].includes(obj.kind) &&
    !['ownerReferences', 'generateName', 'finalizers', 'deletionTimestamp'].some((k) => obj.metadata?.[k])
  const editable = !protectedYaml && allowWrites && Boolean(namespace) && eligible
  const draft = edit ?? yaml
  const base = { ...target, confirm: name }
  const validateYaml = () => {
    if (!editable || masked(draft)) throw new Error('Redacted content cannot be applied.')
    if (stale)
      throw new Error(
        'This object changed while you were editing. Review the current version before applying.',
      )
    if (!changed) throw new Error('Make a change before validating the manifest.')
    if (new TextEncoder().encode(draft).length > 1024 * 1024)
      throw new Error('The manifest exceeds the 1 MiB limit.')
    const next = parse(draft, { maxAliasCount: 0, prettyErrors: false })
    if (
      next?.apiVersion !== obj.apiVersion ||
      next?.kind !== obj.kind ||
      next?.metadata?.name !== name ||
      next?.metadata?.namespace !== namespace
    )
      throw new Error('Keep the API version, kind, name, and namespace unchanged.')
    if (obj.metadata?.resourceVersion && next.metadata.resourceVersion !== obj.metadata.resourceVersion)
      throw new Error('The resource version changed. Discard the edit and review the current object.')
  }
  const beginEdit = () => {
    const value: Obj = { ...obj, metadata: { ...obj.metadata } }
    delete value.status
    for (const field of ['managedFields', 'creationTimestamp', 'uid', 'generation', 'selfLink'])
      delete value.metadata[field]
    const source = stringify(value, { lineWidth: 0 })
    setOriginal(source)
    setEdit(source)
    setEditVersion(obj.metadata?.resourceVersion)
    setComparing(false)
    setPreview('')
    setChecked('')
    setFailure('')
  }
  const checkYaml = async () => {
    setWorking(true)
    setFailure('')
    setChecked('')
    setPreview('')
    try {
      validateYaml()
      const data = await call(clusterId, 'dryRun', { ...base, yaml: draft })
      setPreview(data.text || 'Validation passed')
      setChecked(draft)
      setComparing(true)
    } catch (e) {
      setFailure(message(e))
    } finally {
      setWorking(false)
    }
  }
  useEffect(() => {
    let active = true
    setBusy(true)
    setError('')
    call(clusterId, 'get', target)
      .then((data) => {
        if (!active) return
        if (
          !data ||
          !readable(data) ||
          nameOf(data) !== name ||
          nsOf(data) !== namespace ||
          (initial.kind && data.kind && data.kind !== initial.kind) ||
          (initial.metadata?.uid && data.metadata?.uid !== initial.metadata.uid)
        ) {
          setError('This object was replaced. Reopen it from the list before taking action.')
          return
        }
        setObj(data)
        setVerified(true)
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [target, clusterId, refresh, version, initial, name, namespace])
  const requestClose = async () => {
    if (!working && (!dirty || (await confirmChange('discard', notify)))) close()
  }
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    return () => previous?.focus()
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as Element)?.closest?.('.rb-popup')) return
      if (e.key === 'Escape') {
        e.stopPropagation()
        if (working) return
        if (action) {
          setAction(undefined)
          setFailure('')
        } else requestClose()
      }
      if (e.key === 'Tab') {
        const controls = Array.from(
          dialog.current?.querySelectorAll<HTMLElement>(
            'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea, [tabindex="0"]',
          ) || [],
        ).filter((el) => !el.closest('[hidden]'))
        const first = controls[0],
          last = controls[controls.length - 1]
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
          e.preventDefault()
          last?.focus()
        }
        if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first?.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
    }
  })
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      notify('Copied to clipboard')
    } catch {
      notify('Could not access the clipboard.', true)
    }
  }
  const actions = availableActions(r, obj)
  const actionLabel = action && operations[action][0]
  const dangerous = action && destructive(action)
  const begin = (a: Action) => {
    setFailure('')
    setResult('')
    setConfirmed('')
    setAction(a)
    setAmount(a === 'scale' ? String(desired(obj)) : '')
    const endpoint =
      r === 'services'
        ? obj.spec?.ports?.[0]?.port
        : (obj.spec?.containers || obj.spec?.template?.spec?.containers)?.[0]?.ports?.[0]?.containerPort
    setRemote(String(endpoint || 80))
    setLocal(String(endpoint > 1023 ? endpoint : 8080))
  }
  // Resolve a row shortcut only after refetching the object and checking its identity.
  useEffect(() => {
    if (!pendingShortcut.current || busy || error || !verified) return
    const requested = pendingShortcut.current
    pendingShortcut.current = undefined
    if (actions.includes(requested) && (allowWrites || requested === 'forward')) begin(requested)
    else notify('The resource state changed. Review the available actions.', true)
  }, [busy, error, verified, obj, allowWrites])

  const available = action === 'apply' || action === 'exec' || (!!action && actions.includes(action))
  const validAmount =
    /^\d+$/.test(amount) &&
    Number(amount) <= (action === 'scale' ? 10000 : 1000000) &&
    Number.isSafeInteger(Number(amount)) &&
    Number(amount) >= (action === 'scale' ? 0 : 1)
  const validPort = (value: string) => /^\d+$/.test(value) && Number(value) > 0 && Number(value) < 65536
  const canSubmit =
    available &&
    verified &&
    (allowWrites || action === 'forward') &&
    !working &&
    !error &&
    !busy &&
    readable(obj) &&
    (action !== 'apply' || (editable && changed && !stale && checked === draft)) &&
    (action === 'forward'
      ? validPort(local) && Number(local) >= 1024 && validPort(remote)
      : confirmed === name && (!(action === 'scale' || action === 'rollback') || validAmount))
  const execute = async () => {
    if (!action || !canSubmit) return
    setWorking(true)
    setFailure('')
    try {
      const params: Obj = { ...base }
      if (action === 'apply') {
        validateYaml()
        if (checked !== draft) throw new Error('Validate these changes before applying.')
        params.yaml = draft
      }
      if (action === 'exec') {
        params.command = splitCommand(command)
        params.container = targetContainer
      }
      if (action === 'evict') params.uid = obj.metadata.uid
      if (action === 'rollback') params.revision = Number(amount)
      if (action === 'scale') params.replicas = Number(amount)
      if (action === 'forward') {
        params.localPort = Number(local)
        params.remotePort = Number(remote)
      }
      const data = await call(clusterId, action, params)
      if (action === 'exec') setExecResult(data.text || 'Command completed without output.')
      else if (action === 'forward') {
        const text = 'Forwarding 127.0.0.1:' + (data.localPort || local) + ' → ' + name + ':' + remote
        setResult(text)
        setTunnelId(data.id || '')
        notify(text)
      } else {
        notify(actionLabel + ' succeeded for ' + name)
        setEdit(undefined)
        setPreview('')
        setChecked('')
        reload()
        if (action === 'delete' || action === 'evict') close()
        else setVersion((v) => v + 1)
      }
      setAction(undefined)
    } catch (e) {
      setFailure(message(e))
    } finally {
      setWorking(false)
    }
  }
  const stopForward = async () => {
    setWorking(true)
    try {
      await call(clusterId, 'stopForward', { id: tunnelId })
      setTunnelId('')
      setResult('')
      notify('Port forward stopped')
    } catch (e) {
      notify(message(e), true)
    } finally {
      setWorking(false)
    }
  }
  const switchTab = async (t: Tab) => {
    if (working || action || t === tab || (dirty && !(await confirmChange('discard', notify)))) return
    setEdit(undefined)
    setChecked('')
    setPreview('')
    setFailure('')
    setAction(undefined)
    setTab(t)
  }
  const navigate = (kind: string, targetName: string) => {
    close()
    onNavigate(kind, namespace && namespaced(kind.split('.')[0]) ? namespace + '/' + targetName : targetName)
  }
  const status = stateFor(r, obj)
  return (
    <div
      className="rb-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose()
      }}
    >
      <div
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={name + ' details'}
        className={'rb-drawer' + (wide ? ' rb-wide' : '')}
      >
        <div className="rb-head">
          <div className="rb-path">
            <Box size={15} />
            {obj.kind || r}
            {namespace && (
              <>
                <ChevronRight size={12} />
                {namespace}
              </>
            )}
          </div>
          <button
            className="rb-icon"
            title="Refresh details"
            aria-label="Refresh details"
            disabled={working || busy}
            onClick={() => setVersion((v) => v + 1)}
          >
            <RefreshCw className={busy ? 'rb-spin' : ''} size={15} />
          </button>
          <button
            className="rb-icon rb-size"
            aria-label={wide ? 'Restore panel' : 'Expand panel'}
            onClick={() => setWide(!wide)}
          >
            {wide ? <Minimize2 size={16} /> : <Expand size={16} />}
          </button>
          <button className="rb-icon" disabled={working} aria-label="Close details" onClick={requestClose}>
            <X size={19} />
          </button>
        </div>
        <div className="rb-identity">
          <h2>{name}</h2>
          <button className="rb-icon" title="Copy name" aria-label="Copy name" onClick={() => copy(name)}>
            <Clipboard size={14} />
          </button>
        </div>
        <div className="rb-overline">
          {status && <Badge value={status} />}
          <span title={time(created(obj))}>Created {age(created(obj))} ago</span>
          <div className="rb-push" />
          {!allowWrites && <span className="rb-ns">Read only</span>}
          <ResourceActions
            drawer
            obj={obj}
            kind={r}
            readOnly={!allowWrites}
            sample={clusterId === 'demo'}
            disabled={busy || !!error || !verified || working || dirty || !!action}
            onSelect={(choice) => (isTab(choice) ? switchTab(choice) : begin(choice))}
            onCopy={copy}
          />
        </div>
        <div className="rb-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => switchTab(t)}>
              {t}
            </button>
          ))}
        </div>
        {error && <Notice retry={() => setVersion((v) => v + 1)}>{error}</Notice>}
        {result && (
          <div className="rb-result">
            <Check size={14} />
            {result}
            {tunnelId && (
              <button disabled={working} onClick={stopForward}>
                Stop
              </button>
            )}
            <button className="rb-icon" aria-label="Dismiss" onClick={() => setResult('')}>
              <X size={14} />
            </button>
          </div>
        )}
        {action && (
          <form
            className="rb-operation"
            onSubmit={(e) => {
              e.preventDefault()
              void execute()
            }}
          >
            <strong>
              {actionLabel} · {name}
            </strong>
            <span className="rb-hint">
              Context · {props.clusterLabel} {namespace && <> / Namespace · {namespace}</>}
            </span>
            {!available && (
              <Notice>The resource state changed. Cancel and choose an available action.</Notice>
            )}
            {action === 'evict' && (
              <p>
                Kubernetes checks disruption budgets before evicting this pod.{' '}
                {arr(obj.metadata?.ownerReferences).some((o) => o.controller)
                  ? 'Its controller may create a replacement.'
                  : 'No controlling owner was found. This pod may not return.'}{' '}
                Local pod data can be lost.
              </p>
            )}
            {action === 'pauseRollout' && <p>Pause the deployment rollout. Existing pods keep running.</p>}
            {action === 'resumeRollout' && (
              <p>Resume the rollout, including any pending changes to the pod template.</p>
            )}
            {action === 'suspendSchedule' && <p>Skip scheduled runs. Jobs already running will continue.</p>}
            {action === 'resumeSchedule' && <p>Resume scheduling. Missed runs may start immediately.</p>}
            {action === 'delete' && (
              <p>
                {isPod
                  ? 'Direct deletion bypasses disruption budgets. An unmanaged pod may not return. Consider eviction first.'
                  : 'Deleting this resource may also remove dependent objects. This cannot be undone.'}
              </p>
            )}
            {action === 'drain' && (
              <p>
                Draining evicts eligible pods and marks the node unschedulable. Review disruption budgets and
                spare capacity first.
              </p>
            )}
            {action === 'restart' && (
              <p>Pods will be replaced according to the workload’s rollout strategy.</p>
            )}
            {action === 'cordon' && <p>New pods will no longer be scheduled on this node.</p>}
            {action === 'uncordon' && <p>Allow new pods to be scheduled on this node.</p>}
            {action === 'exec' && <pre className="rb-snippet">{targetContainer + '  $ ' + command}</pre>}
            {action === 'apply' &&
              (stale ? (
                <Notice>This object changed. Cancel and review the latest version before applying.</Notice>
              ) : (
                <details className="rb-final-diff" open>
                  <summary>Review changes</summary>
                  <YamlComparison original={original} draft={draft} />
                </details>
              ))}
            {(action === 'scale' || action === 'rollback') && (
              <label>
                {action === 'scale' ? 'Desired replicas' : 'Target revision'}
                <input
                  required
                  type="number"
                  min={action === 'scale' ? '0' : '1'}
                  max={action === 'scale' ? '10000' : '1000000'}
                  step="1"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </label>
            )}
            {action === 'forward' ? (
              <>
                <p>Listen only on 127.0.0.1. Manage active connections in Port forwards.</p>
                <div className="rb-inline">
                  <label>
                    Local port
                    <input
                      required
                      type="number"
                      min="1024"
                      max="65535"
                      value={local}
                      onChange={(e) => setLocal(e.target.value)}
                    />
                  </label>
                  <label>
                    Remote port
                    <input
                      required
                      type="number"
                      min="1"
                      max="65535"
                      value={remote}
                      onChange={(e) => setRemote(e.target.value)}
                    />
                  </label>
                </div>
              </>
            ) : (
              <label>
                Type <b>{name}</b> to confirm
                <input
                  required
                  autoComplete="off"
                  spellCheck={false}
                  value={confirmed}
                  onChange={(e) => setConfirmed(e.target.value)}
                />
              </label>
            )}
            {failure && <Notice>{failure}</Notice>}
            <div className="rb-inline">
              <button
                type="button"
                disabled={working}
                onClick={() => {
                  setFailure('')
                  setAction(undefined)
                }}
              >
                Cancel
              </button>
              <button type="submit" disabled={!canSubmit} className={dangerous ? 'rb-danger' : 'rb-primary'}>
                {working && <Loader2 size={14} className="rb-spin" />}
                {actionLabel}
              </button>
            </div>
          </form>
        )}
        {!verified && busy && <Loading>Checking resource…</Loading>}
        {verified && !error && (
          <div className="rb-body" key={tab} role="tabpanel" hidden={!!action}>
            {r === 'nodes' && (tab === 'Connect' || tab === 'Node logs' || tab === 'Pods') && (
              <Suspense fallback={<Loading>Opening node…</Loading>}>
                <NodePanel
                  tab={tab}
                  clusterId={clusterId}
                  clusterLabel={props.clusterLabel}
                  node={obj}
                  namespace={props.namespace}
                  allowWrites={allowWrites}
                  refresh={refresh + version}
                  onPod={(key) => navigate('pods', key)}
                  showScheduled={() => switchTab('Pods')}
                  renderLogs={(pod, back) => (
                    <NodePodLogs clusterId={clusterId} pod={pod} back={back} revision={refresh + version} />
                  )}
                  notify={notify}
                />
              </Suspense>
            )}
            {tab === 'Overview' && (
              <Overview
                o={obj}
                kind={r}
                navigate={navigate}
                clusterId={clusterId}
                revision={refresh + version}
                logs={(c) => {
                  setContainer(c)
                  switchTab('Logs')
                }}
              />
            )}
            {tab === 'Events' && <Events clusterId={clusterId} o={obj} revision={refresh + version} />}
            {(tab === 'Describe' || tab === 'Rollout') && (
              <TextPanel
                clusterId={clusterId}
                target={target}
                action={tab === 'Describe' ? 'describe' : 'rolloutHistory'}
                revision={refresh + version}
                copy={copy}
              />
            )}
            {tab === 'Logs' && (
              <PodLogs
                clusterId={clusterId}
                target={target}
                containers={allContainers}
                selected={targetContainer}
                setSelected={setContainer}
                revision={refresh + version}
              />
            )}
            {tab === 'Exec' && allowWrites && (
              <div className="rb-pane">
                <h3>
                  <Terminal size={16} />
                  Run a command
                </h3>
                <p className="rb-hint">
                  Run a single non-interactive command. Quote arguments that contain spaces. Shell syntax is
                  not interpreted automatically.
                </p>
                <div className="rb-inline">
                  <select
                    value={targetContainer}
                    aria-label="Exec container"
                    onChange={(e) => setContainer(e.target.value)}
                  >
                    {allContainers.map((c) => (
                      <option key={c.name}>{c.name}</option>
                    ))}
                  </select>
                </div>
                <form
                  className="rb-inline"
                  onSubmit={(e) => {
                    e.preventDefault()
                    begin('exec')
                  }}
                >
                  <input
                    className="rb-mono rb-grow"
                    aria-label="Command"
                    autoComplete="off"
                    placeholder="e.g. printenv HOSTNAME"
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                  />
                  <button
                    className="rb-primary"
                    disabled={!command.trim() || !targetContainer || !!error || busy}
                  >
                    <Play size={13} />
                    Run
                  </button>
                </form>
                {execResult && <pre className="rb-output">{execResult}</pre>}
              </div>
            )}
            {tab === 'YAML' && (
              <div className="rb-pane rb-fill">
                {saveError && <Notice>{saveError}</Notice>}
                <div className="rb-inline">
                  <button onClick={() => copy(draft)}>
                    <Clipboard size={14} />
                    Copy
                  </button>
                  <button
                    aria-label="Download YAML"
                    title="Download YAML"
                    onClick={() => download(name + '.yaml', draft)}
                  >
                    <Download size={14} />
                  </button>
                  <div className="rb-push" />
                  {editable && !dirty && (
                    <button disabled={!!error || busy} onClick={beginEdit}>
                      <FileText size={14} />
                      Edit YAML
                    </button>
                  )}
                  {dirty && (
                    <>
                      <button
                        disabled={working}
                        onClick={() => {
                          setEdit(undefined)
                          setFailure('')
                          setPreview('')
                          setChecked('')
                        }}
                      >
                        Discard
                      </button>
                      <button
                        disabled={working || busy || !editable || !changed || stale || !!error}
                        onClick={checkYaml}
                      >
                        {working && <Loader2 size={14} className="rb-spin" />}Dry run
                      </button>
                      <button
                        className="rb-primary"
                        disabled={
                          working ||
                          busy ||
                          !checked ||
                          checked !== draft ||
                          stale ||
                          !changed ||
                          !editable ||
                          !!error
                        }
                        onClick={() => begin('apply')}
                      >
                        Apply
                      </button>
                    </>
                  )}
                </div>
                {dirty && (
                  <div className="rb-edit-modes">
                    <div role="group" aria-label="YAML view">
                      <button aria-pressed={!comparing} onClick={() => setComparing(false)}>
                        Editor
                      </button>
                      <button aria-pressed={comparing} onClick={() => setComparing(true)}>
                        Changes
                      </button>
                    </div>
                    <small>
                      {stale
                        ? 'Version changed'
                        : !changed
                          ? 'No changes'
                          : checked === draft
                            ? 'Validated'
                            : 'Unvalidated changes'}
                    </small>
                  </div>
                )}
                {stale && (
                  <Notice>
                    The server version changed. Copy your draft if needed, then discard it and review the
                    latest version.
                  </Notice>
                )}
                {!protectedYaml && allowWrites && !editable && (
                  <p className="rb-hint">
                    This object is read only. Editing is available for supported, independently managed
                    namespaced resources.
                  </p>
                )}
                {protectedYaml && (
                  <p className="rb-hint">
                    Protected values are hidden. Applying a redacted manifest is disabled.
                  </p>
                )}
                {failure && !action && <Notice>{failure}</Notice>}
                {preview && !stale && (
                  <details className="rb-preview">
                    <summary>Dry run succeeded · View server output</summary>
                    <pre className="rb-snippet">{preview}</pre>
                  </details>
                )}
                {dirty && comparing && <YamlComparison original={original} draft={draft} />}
                <textarea
                  hidden={dirty && comparing}
                  spellCheck={false}
                  aria-label="Resource YAML"
                  wrap="off"
                  className="rb-yaml"
                  readOnly={!dirty || !editable || working}
                  value={draft}
                  onChange={(e) => {
                    setEdit(e.target.value)
                    setPreview('')
                    setChecked('')
                    setFailure('')
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function splitCommand(command: string) {
  const words: string[] = []
  let value = '',
    quote = '',
    escaped = false,
    pending = false
  for (const c of command.trim()) {
    if (escaped) {
      value += c
      escaped = false
    } else if (c === '\\' && quote !== "'") escaped = true
    else if (quote) {
      if (c === quote) quote = ''
      else value += c
    } else if (c === '"' || c === "'") {
      quote = c
      pending = true
    } else if (/\s/.test(c)) {
      if (pending || value) words.push(value)
      value = ''
      pending = false
    } else value += c
  }
  if (escaped || quote) throw new Error('Close the quote or finish the escaped argument.')
  if (value || pending) words.push(value)
  if (!words[0]) throw new Error('Enter a command to run.')
  return words
}

type Nav = (resource: string, name: string) => void
type DetailsProps = { o: Obj; clusterId: string; revision: number }
function Overview({
  o,
  kind,
  navigate,
  logs,
  clusterId,
  revision,
}: DetailsProps & { kind: string; navigate: Nav; logs: (c: string) => void }) {
  const md = o.metadata || {},
    spec = o.spec || {},
    s = o.status || {}
  const details: [string, ReactNode][] = []
  const add = (label: string, value: ReactNode) => {
    if (value !== undefined && value !== null && value !== '') details.push([label, value])
  }
  const link = (resource: string, name: string, label = name) =>
    name ? (
      <button className="rb-link" onClick={() => navigate(resource, name)}>
        {label}
      </button>
    ) : null
  const owner = arr(md.ownerReferences).find((ref) => ref.controller) || arr(md.ownerReferences)[0]
  if (owner)
    add(
      'Owner',
      resourceByKind[owner.kind]
        ? link(resourceByKind[owner.kind], owner.name, refText(owner))
        : refText(owner),
    )
  add('Node', link('nodes', spec.nodeName))
  add('Pod IP', s.podIP)
  add('Host IP', s.hostIP)
  add('Service account', link('serviceaccounts', spec.serviceAccountName))
  if (kind === 'nodes') {
    add('Kubelet', s.nodeInfo?.kubeletVersion)
    add('System', [s.nodeInfo?.osImage, s.nodeInfo?.architecture].filter(Boolean).join(' · '))
    add('Runtime', s.nodeInfo?.containerRuntimeVersion)
    add(
      'Addresses',
      arr(s.addresses)
        .map((a) => a.address)
        .join(', '),
    )
    add(
      'Allocatable',
      Object.entries(s.allocatable || {})
        .map(([k, v]) => k + ' ' + v)
        .join(' · '),
    )
    add(
      'Taints',
      arr(spec.taints)
        .map((t) => t.key + (t.value ? '=' + t.value : '') + ':' + t.effect)
        .join(', '),
    )
  }
  if (kind === 'services') {
    add('Service type', spec.type)
    add('Cluster IP', spec.clusterIP)
    add('Ports', portText(o))
    add('External IP', ingress(o))
  }
  if (scalable.includes(kind) || kind === 'daemonsets') {
    add('Ready replicas', ready(o) + ' of ' + desired(o))
    add('Strategy', spec.strategy?.type || spec.updateStrategy?.type)
  }
  add('Class', spec.storageClassName || spec.ingressClassName)
  add('Volume', link('persistentvolumes', spec.volumeName))
  add('Schedule', spec.schedule)
  add('Type', o.type)
  add('Reason', o.reason || s.reason)
  add('Message', o.message || o.note || s.message)
  if (kind === 'events') {
    const ref = objectRef(o)
    add(
      'Object',
      resourceByKind[ref.kind] ? link(resourceByKind[ref.kind], ref.name, refText(ref)) : refText(ref),
    )
    add('Last seen', time(lastSeen(o)))
    add('Occurrences', o.series?.count || o.count || 1)
  }
  if (kind === 'configmaps' || kind === 'secrets') add('Data keys', Object.keys(o.data || {}).join(', '))
  add('Created', time(created(o)))
  add('API version', o.apiVersion)
  add('UID', md.uid)
  const selector = kind === 'services' ? spec.selector : spec.selector?.matchLabels
  const selectorText = labels(selector).join(',')
  const containers = [
    ...arr(spec.initContainers),
    ...arr(spec.containers),
    ...arr(spec.ephemeralContainers),
    ...arr(spec.template?.spec?.containers),
  ]
  const states = [...arr(s.initContainerStatuses), ...statuses(o), ...arr(s.ephemeralContainerStatuses)]
  const annotations = Object.entries(md.annotations || {}).filter(
    ([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration',
  )
  return (
    <div className="rb-overview">
      <section>
        <h3>Properties</h3>
        <dl>
          {details.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </section>
      {containers.length > 0 && (
        <section>
          <h3>
            Containers <small>{containers.length}</small>
          </h3>
          {containers.map((c) => {
            const state = states.find((a) => a.name === c.name)
            const desc =
              state?.state?.waiting?.reason ||
              state?.state?.terminated?.reason ||
              (state?.state?.running && 'Running')
            return (
              <div key={c.name} className="rb-card">
                <div className="rb-inline">
                  <strong>{c.name}</strong>
                  {desc && <Badge value={desc} />}
                  <div className="rb-push" />
                  {kind === 'pods' && (
                    <button onClick={() => logs(c.name)}>
                      <FileText size={13} />
                      Logs
                    </button>
                  )}
                </div>
                <code>{c.image}</code>
                {state && (
                  <small>
                    {state.ready ? 'Ready' : 'Not ready'} · {state.restartCount || 0} restarts
                    {state.lastState?.terminated?.reason &&
                      ' · Last exit: ' + state.lastState.terminated.reason}
                  </small>
                )}
                {['requests', 'limits'].map(
                  (t) =>
                    c.resources?.[t] && (
                      <small key={t}>
                        {t === 'requests' ? 'Requests' : 'Limits'} ·{' '}
                        {Object.entries(c.resources[t])
                          .map(([k, v]) => k + ' ' + v)
                          .join(', ')}
                      </small>
                    ),
                )}
                {c.ports?.length > 0 && (
                  <small>
                    Ports ·{' '}
                    {arr(c.ports)
                      .map((p) => p.containerPort + '/' + (p.protocol || 'TCP'))
                      .join(', ')}
                  </small>
                )}
              </div>
            )
          })}
        </section>
      )}
      {labels(md.labels).length > 0 && (
        <section>
          <h3>Labels</h3>
          <div className="rb-chips">
            {labels(md.labels).map((v) => (
              <span className="rb-tag" key={v}>
                {v}
              </span>
            ))}
          </div>
        </section>
      )}
      {selectorText && namespaceAllowed(o) && (
        <RelatedPods
          clusterId={clusterId}
          ns={nsOf(o)}
          selector={selectorText}
          revision={revision}
          navigate={navigate}
        />
      )}
      {arr(s.conditions).length > 0 && (
        <section>
          <h3>Conditions</h3>
          {arr(s.conditions).map((c, i) => (
            <details className="rb-condition" key={i}>
              <summary>
                <span>{c.type}</span>
                <span className={'rb-badge rb-' + (c.status === 'True' ? 'good' : 'warn')}>{c.status}</span>
              </summary>
              <p>
                {[c.reason, c.message, c.lastTransitionTime && time(c.lastTransitionTime)]
                  .filter(Boolean)
                  .join(' · ') || 'No further details'}
              </p>
            </details>
          ))}
        </section>
      )}
      {annotations.length > 0 && !['secrets', 'configmaps'].includes(kind) && (
        <section>
          <details>
            <summary>Annotations ({annotations.length})</summary>
            {annotations.map(([k, v]) => (
              <div className="rb-annotation" key={k}>
                <strong>{k}</strong>
                <code>{String(v)}</code>
              </div>
            ))}
          </details>
        </section>
      )}
    </div>
  )
}
function namespaceAllowed(o: Obj) {
  return Boolean(nsOf(o)) && !o.spec?.selector?.matchExpressions?.length
}
function RelatedPods({
  clusterId,
  ns,
  selector,
  revision,
  navigate,
}: {
  clusterId: string
  ns: string
  selector: string
  revision: number
  navigate: Nav
}) {
  const [pods, setPods] = useState<Obj[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setError('')
    call(clusterId, 'list', { resource: 'pods', namespace: ns, selector, limit: 100 })
      .then((data) => {
        if (active) setPods(arr(data.items))
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
    return () => {
      active = false
    }
  }, [clusterId, ns, selector, revision])
  return (
    <section>
      <h3>Matching pods</h3>
      <p className="rb-hint">{selector}</p>
      {error ? (
        <Notice>{error}</Notice>
      ) : !pods ? (
        <Loading />
      ) : pods.length ? (
        pods.map((p) => (
          <div key={keyOf(p)} className="rb-peer">
            <button className="rb-link" onClick={() => navigate('pods', nameOf(p))}>
              {nameOf(p)}
            </button>
            <Badge value={stateFor('pods', p)} />
          </div>
        ))
      ) : (
        <p>No pods match this selector.</p>
      )}
    </section>
  )
}
function Events({ clusterId, o, revision }: DetailsProps) {
  const [events, setEvents] = useState<Obj[]>()
  const [error, setError] = useState('')
  const uid = o.metadata?.uid
  const name = nameOf(o),
    ns = nsOf(o)
  useEffect(() => {
    let active = true
    setError('')
    call(clusterId, 'list', {
      resource: 'events',
      namespace: ns || undefined,
      fieldSelector: uid ? 'involvedObject.uid=' + uid : 'involvedObject.name=' + name,
    })
      .then((data) => {
        if (!active) return
        setEvents(
          arr(data.items)
            .filter((e) => {
              const ref = objectRef(e)
              return ref.uid && uid ? ref.uid === uid : ref.name === name && (!ns || nsOf(e) === ns)
            })
            .sort((a, b) => lastSeen(b).localeCompare(lastSeen(a))),
        )
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
    return () => {
      active = false
    }
  }, [clusterId, name, ns, uid, revision])
  if (error) return <Notice>{error}</Notice>
  if (!events) return <Loading />
  return events.length ? (
    <div className="rb-pane">
      {events.map((e) => (
        <div className="rb-card" key={keyOf(e)}>
          <div className="rb-inline">
            <Badge value={e.type || 'Normal'} />
            <strong>{e.reason}</strong>
            <div className="rb-push" />
            <small title={time(lastSeen(e))}>{age(lastSeen(e))} ago</small>
          </div>
          <p>{e.message || e.note}</p>
          <small>
            {[
              e.reportingComponent || e.source?.component,
              (e.series?.count || e.count || 1) + ' occurrence(s)',
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        </div>
      ))}
    </div>
  ) : (
    <div className="rb-empty">
      <Check size={20} />
      No events found for this object.
    </div>
  )
}
type TextProps = { clusterId: string; target: Obj; revision: number }
function TextPanel({
  clusterId,
  target,
  action,
  revision,
  copy,
}: TextProps & { action: string; copy: (text: string) => void }) {
  const { download, saveError } = useDownload()
  const [text, setText] = useState<string>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setError('')
    call(clusterId, action, target)
      .then((data) => {
        if (active) setText(data.text || '')
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
    return () => {
      active = false
    }
  }, [clusterId, target, action, revision])
  if (error) return <Notice>{error}</Notice>
  if (text === undefined) return <Loading />
  return (
    <div className="rb-pane rb-fill">
      <div className="rb-inline">
        <button onClick={() => copy(text)}>
          <Clipboard size={14} />
          Copy
        </button>
        <button onClick={() => download(target.name + '-' + action + '.txt', text)}>
          <Download size={14} />
          Download
        </button>
      </div>
      {saveError && <Notice>{saveError}</Notice>}
      <pre className="rb-output">{text || 'No output returned.'}</pre>
    </div>
  )
}
function NodePodLogs({
  clusterId,
  pod,
  back,
  revision,
}: {
  clusterId: string
  pod: Obj
  back: () => void
  revision: number
}) {
  const target = useMemo(() => ({ resource: 'pods', name: nameOf(pod), namespace: nsOf(pod) }), [pod])
  const containers = [
    ...arr(pod.spec?.containers),
    ...arr(pod.spec?.initContainers),
    ...arr(pod.spec?.ephemeralContainers),
  ]
  const [container, setContainer] = useState(containers[0]?.name || '')
  return (
    <div className="np-pod-logs">
      <div className="rb-inline">
        <button className="rb-link" onClick={back}>
          ← Scheduled pods
        </button>
        <small>{keyOf(pod)}</small>
      </div>
      <PodLogs
        clusterId={clusterId}
        target={target}
        containers={containers}
        selected={container}
        setSelected={setContainer}
        revision={revision}
      />
    </div>
  )
}

function PodLogs({
  clusterId,
  target,
  revision,
  containers,
  selected,
  setSelected,
}: TextProps & { containers: Obj[]; selected: string; setSelected: (v: string) => void }) {
  const { download, saveError } = useDownload()
  const [since, setSince] = useState('1h')
  const [tail, setTail] = useState(500)
  const [previous, setPrevious] = useState(false)
  const [timestamps, setTimestamps] = useState(true)
  const [follow, setFollow] = useState(true)
  const [wrap, setWrap] = useState(true)
  const [filter, setFilter] = useState('')
  const [retry, setRetry] = useState(0)
  const [logs, setLogs] = useState<{ source: string; text: string }>()
  const [error, setError] = useState('')
  const scroll = useRef<HTMLPreElement>(null)
  const source = [selected, since, tail, previous, timestamps].join('|')
  const live = follow && !previous
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const read = async () => {
      try {
        const data = await call(clusterId, 'logs', {
          ...target,
          container: selected || undefined,
          since: since || undefined,
          tail,
          previous,
          timestamps,
        })
        if (active) {
          setLogs({ source, text: String(data.text ?? '') })
          setError('')
        }
      } catch (e) {
        if (active) setError(message(e))
      }
      if (active && live) timer = setTimeout(read, 4000)
    }
    setError('')
    void read()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [clusterId, target, selected, since, tail, previous, timestamps, source, retry, revision, live])
  const raw = logs?.source === source ? logs.text : undefined
  const lines = useMemo(
    () =>
      raw
        ?.split('\n')
        .filter(
          (line, i, all) => (line || i < all.length - 1) && line.toLowerCase().includes(filter.toLowerCase()),
        ) || [],
    [raw, filter],
  )
  useEffect(() => {
    if (live && scroll.current && !filter) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [raw, live, filter])
  return (
    <div className="rb-pane rb-fill">
      <div className="rb-inline">
        <select
          aria-label="Container"
          className="rb-grow"
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
        >
          {containers.map((c) => (
            <option key={c.name}>{c.name}</option>
          ))}
        </select>
        <select aria-label="Log window" value={since} onChange={(e) => setSince(e.target.value)}>
          {['5m', '15m', '1h', '6h', '24h', ''].map((v) => (
            <option key={v} value={v}>
              {v ? 'Last ' + v : 'All time'}
            </option>
          ))}
        </select>
        <select aria-label="Tail lines" value={tail} onChange={(e) => setTail(Number(e.target.value))}>
          {[100, 500, 1000, 2000, 5000].map((n) => (
            <option value={n} key={n}>
              {n} lines
            </option>
          ))}
        </select>
      </div>
      <div className="rb-inline">
        <label className="rb-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="Search logs"
            placeholder="Filter log lines"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
        <button
          disabled={previous}
          aria-pressed={live}
          className={live ? 'rb-active' : ''}
          onClick={() => setFollow(!follow)}
        >
          {live ? <Pause size={13} /> : <Play size={13} />}
          {live ? 'Pause' : 'Follow'}
        </button>
        <button title="Refresh logs" aria-label="Refresh logs" onClick={() => setRetry((v) => v + 1)}>
          <RefreshCw size={14} />
        </button>
        <button
          title="Download loaded logs"
          aria-label="Download loaded logs"
          disabled={!raw}
          onClick={() => download(target.name + '-' + selected + '.log', raw || '')}
        >
          <Download size={14} />
        </button>
      </div>
      <div className="rb-inline rb-options">
        <label>
          <input type="checkbox" checked={previous} onChange={(e) => setPrevious(e.target.checked)} />
          Previous
        </label>
        <label>
          <input type="checkbox" checked={timestamps} onChange={(e) => setTimestamps(e.target.checked)} />
          Timestamps
        </label>
        <label>
          <input type="checkbox" checked={wrap} onChange={(e) => setWrap(e.target.checked)} />
          Wrap
        </label>
        <div className="rb-push" />
        <small>
          {live && !error ? 'Live · ' : ''}
          {lines.length} lines
        </small>
      </div>
      {error && <Notice retry={() => setRetry((v) => v + 1)}>{error}</Notice>}
      {saveError && <Notice>{saveError}</Notice>}
      {raw === undefined ? (
        !error && <Loading>Loading logs…</Loading>
      ) : (
        <pre
          className="rb-output rb-terminal"
          tabIndex={0}
          ref={scroll}
          style={{ whiteSpace: wrap ? 'pre-wrap' : 'pre' }}
        >
          {lines.join('\n') || (filter ? 'No matching lines.' : 'No logs in this window.')}
        </pre>
      )}
    </div>
  )
}
