import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Box,
  ChevronRight,
  Cpu,
  GitBranch,
  Info,
  LoaderCircle,
  Network,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react'
import { ago, call, errorText } from './api'
import './diagnostics.css'

type Props = {
  page: string
  clusterId: string
  namespace: string
  refresh: number
  onNavigate: (resource: string, name?: string) => void
  notify: (msg: string, error?: boolean) => void
}
type Obj = Record<string, any>
type Data = { rows: Obj[]; error?: string; partial?: boolean }
type DataSet = Record<string, Data>
type View = Props & { data: DataSet }
const resources: Record<string, string[]> = {
  capacity: ['nodes', 'pods', 'poddisruptionbudgets'],
  signals: ['pods', 'events', 'deployments'],
  topology: ['services', 'pods'],
}
const labels: Record<string, string> = {
  nodes: 'Nodes',
  pods: 'Pods',
  poddisruptionbudgets: 'Disruption budgets',
  events: 'Events',
  deployments: 'Deployments',
  services: 'Services',
}
const rows = (x: unknown): Obj[] => (Array.isArray(x) ? x : [])
const name = (o: Obj): string => o.metadata?.name ?? ''
const ns = (o: Obj): string => o.metadata?.namespace ?? ''
const key = (o: Obj) => ns(o) + '/' + name(o)
const ident = (o: Obj) => o.metadata?.uid || key(o)
const searchFor = (s: string, ...values: unknown[]) =>
  values.join(' ').toLowerCase().includes(s.trim().toLowerCase())
const active = (p: Obj) => !['Succeeded', 'Failed'].includes(p.status?.phase)
const condition = (o: Obj, type: string) => rows(o.status?.conditions).find((c) => c.type === type)
const ready = (p: Obj) => !p.metadata?.deletionTimestamp && condition(p, 'Ready')?.status === 'True'
const current = (d: Data) => !d.error && !d.partial
const result = (d: Data, count: number): string =>
  d.error ? '—' : count.toLocaleString() + (d.partial ? '+' : '')
const pairs = (x: Obj = {}) => Object.entries(x || {}).map(([k, v]) => k + '=' + v)
const matches = (map: Obj, spec: Obj) => Object.entries(spec || {}).every(([k, v]) => map?.[k] === v)
function selectedBy(p: Obj, selector: Obj | null | undefined, allowEmpty = false) {
  if (!selector) return false
  const map = p.metadata?.labels || {}
  const expressions = rows(selector.matchExpressions)
  if (!allowEmpty && !expressions.length && !Object.keys(selector.matchLabels || {}).length) return false
  return (
    matches(map, selector.matchLabels) &&
    expressions.every((e) => {
      const has = Object.prototype.hasOwnProperty.call(map, e.key)
      if (e.operator === 'Exists') return has
      if (e.operator === 'DoesNotExist') return !has
      if (e.operator === 'In') return has && e.values?.includes(map[e.key])
      if (e.operator === 'NotIn') return !has || !e.values?.includes(map[e.key])
      return false
    })
  )
}
function Message({ children, warn = false }: { children: ReactNode; warn?: boolean }) {
  return (
    <div className={'dg-message' + (warn ? ' dg-warning' : '')} role={warn ? 'alert' : 'status'}>
      {warn ? <AlertTriangle /> : <Info />}
      <div>{children}</div>
    </div>
  )
}
function Empty({ children }: { children: ReactNode }) {
  return <div className="dg-empty">{children}</div>
}
function Filter({ value, onChange, label }: { value: string; onChange: (s: string) => void; label: string }) {
  return (
    <label className="dg-search">
      <Search />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}
function Stats({ entries }: { entries: [string, ReactNode, string, string?][] }) {
  return (
    <div className="dg-stats">
      {entries.map(([title, v, sub, tone]) => (
        <div key={title}>
          <span>{title}</span>
          <b className={tone ? 'dg-' + tone : ''}>{v}</b>
          <small>{sub}</small>
        </div>
      ))}
    </div>
  )
}
function Tag({ children, level = '' }: { children: ReactNode; level?: string }) {
  return <span className={'dg-tag dg-' + level}>{children}</span>
}
function ResourceLink({
  o,
  type,
  nav,
  children,
}: {
  o: Obj
  type: string
  nav: Props['onNavigate']
  children?: ReactNode
}) {
  return (
    <button className="dg-link" title={'Open ' + name(o)} onClick={() => nav(type, name(o))}>
      {children || name(o)}
      <ArrowUpRight />
    </button>
  )
}
const componentRules: [string, RegExp][] =
  import.meta.env.MODE === 'vscode'
    ? [
        ['Services', /(?:^|[-_ ])(?:api|service|gateway)(?:[-_ ]|$)/],
        ['Workers', /(?:^|[-_ ])(?:worker|renderer|consumer|batch)(?:[-_ ]|$)/],
        ['Monitoring', /(?:^|[-_ ])(?:monitoring|metrics|telemetry)(?:[-_ ]|$)/],
        ['System', /(?:^|[-_ ])(?:kube-system|control-plane|scheduler|ingress)(?:[-_ ]|$)/],
      ]
    : [
        ['Face detection', /face[-_ ]?detect|(?:^|[-_ ])(?:fd|facedet)(?:[-_ ]|$)/],
        ['Liveness', /liveness|(?:^|[-_ ])(?:passive|active)[-_ ]?live/],
        ['Face recognition', /face[-_ ]?(?:recog|match)|(?:^|[-_ ])fr(?:[-_ ]|$)/],
        ['API', /(?:^|[-_ ])api(?:[-_ ]|$)|dataplane-api|control-plane|sessionapi/],
      ]
const components = [...componentRules.map(([label]) => label), 'Other']
function groupFor(o: Obj): string {
  const text = [
    name(o),
    ns(o),
    ...Object.values(o.metadata?.labels || {}),
    ...rows(o.spec?.containers).map((c) => c.name),
  ]
    .join(' ')
    .toLowerCase()
  return componentRules.find(([, pattern]) => pattern.test(text))?.[0] ?? 'Other'
}

export default function Diagnostics(props: Props) {
  return <DiagnosticsPage key={[props.clusterId, props.namespace, props.page].join(':')} {...props} />
}
function DiagnosticsPage(props: Props) {
  const { page, clusterId, namespace, refresh } = props
  const [data, setData] = useState<DataSet>({})
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(true)
  const types = resources[page] || resources.signals
  useEffect(() => {
    let active = true
    setBusy(true)
    const next: DataSet = {}
    const load = async (resource: string) => {
      const scope = resource === 'nodes' || namespace === '*' ? undefined : namespace || undefined
      try {
        const resp = await call(clusterId, 'list', { resource, namespace: scope, limit: 2000 })
        next[resource] = { rows: rows(resp.items), partial: Boolean(resp.truncated || resp.continue) }
      } catch (e) {
        next[resource] = { rows: [], error: errorText(e) }
      }
      if (active) setData((old) => (types.every((t) => old[t]) ? old : { ...next }))
    }
    void Promise.all(types.map(load)).then(() => {
      if (active) {
        setData(next)
        setBusy(false)
      }
    })
    return () => {
      active = false
    }
  }, [types, clusterId, namespace, refresh, retry])
  const complete = types.every((t) => data[t])
  const problems = types.filter((t) => data[t]?.error || data[t]?.partial)
  const ViewPage = page === 'capacity' ? Capacity : page === 'topology' ? Topology : Signals
  return (
    <div className="dg-root">
      {busy && (
        <div className="dg-loading" role="status">
          <LoaderCircle />
          {complete ? 'Refreshing observations…' : 'Reading cluster resources…'}
        </div>
      )}
      {!!problems.length && (
        <Message warn>
          <div className="dg-row">
            <strong>Incomplete cluster view</strong>
            <button className="dg-link" disabled={busy} onClick={() => setRetry((v) => v + 1)}>
              <RefreshCw />
              Retry
            </button>
          </div>
          {problems.map((t) => (
            <div key={t}>
              {labels[t]} ·{' '}
              {data[t].error
                ? (/forbidden|unauthori[sz]ed|permission|cannot list|denied/i.test(data[t].error!)
                    ? 'List access denied. '
                    : 'Unavailable. ') + data[t].error
                : 'Only the first ' + data[t].rows.length + ' results are available.'}
            </div>
          ))}
        </Message>
      )}
      {complete && <ViewPage {...props} data={data} />}
    </div>
  )
}

const gpuKey = (s: string) => /(?:^|\/)(?:gpu(?:[-.].*)?|mig-.+|gpu\.intel\.com|xe|i915)$/i.test(s)
const quantity = (x: unknown) => {
  const n = Number(x)
  return Number.isFinite(n) && n > 0 ? n : 0
}
function gpuRequest(p: Obj, gpu: string) {
  const request = (c: Obj) => quantity(c.resources?.requests?.[gpu] ?? c.resources?.limits?.[gpu])
  let sidecars = 0,
    init = 0
  for (const c of rows(p.spec?.initContainers)) {
    if (c.restartPolicy === 'Always') sidecars += request(c)
    init = Math.max(init, sidecars + (c.restartPolicy === 'Always' ? 0 : request(c)))
  }
  const regular = rows(p.spec?.containers).reduce((n, c) => n + request(c), sidecars)
  return (
    Math.max(regular, init, quantity(p.spec?.resources?.requests?.[gpu])) + quantity(p.spec?.overhead?.[gpu])
  )
}
const staticPod = (p: Obj) =>
  p.metadata?.annotations?.['kubernetes.io/config.mirror'] ||
  rows(p.metadata?.ownerReferences).some((c) => c.kind === 'DaemonSet')
const hardTaints = (n: Obj) =>
  rows(n.spec?.taints).filter((t) => t.effect === 'NoSchedule' || t.effect === 'NoExecute')
function nodeStatus(n: Obj) {
  if (n.metadata?.deletionTimestamp) return 'Terminating'
  if (condition(n, 'Ready')?.status !== 'True') return 'Not ready'
  if (n.spec?.unschedulable) return 'Cordoned'
  if (hardTaints(n).length) return 'Tainted'
  return 'Eligible'
}
function tolerates(p: Obj, n: Obj) {
  return hardTaints(n).every((t) =>
    rows(p.spec?.tolerations).some(
      (x) =>
        (!x.effect || x.effect === t.effect) &&
        (x.operator === 'Exists'
          ? !x.key || x.key === t.key
          : x.key === t.key && (x.value || '') === (t.value || '')) &&
        !(t.effect === 'NoExecute' && x.tolerationSeconds != null),
    ),
  )
}
type NodeRow = { node: Obj; pods: Obj[]; used: number; total: number; state: string; free: number }
function simulate(candidates: NodeRow[], workloads: Obj[], gpu: string) {
  const free = new Map(candidates.map((n) => [name(n.node), n.free]))
  return [...workloads]
    .sort((a, b) => gpuRequest(b, gpu) - gpuRequest(a, gpu))
    .map((p) => {
      const amount = gpuRequest(p, gpu)
      const fit = candidates.filter(
        (n) =>
          ['Eligible', 'Tainted'].includes(n.state) &&
          (free.get(name(n.node)) || 0) >= amount &&
          matches(n.node.metadata?.labels, p.spec?.nodeSelector) &&
          tolerates(p, n.node),
      )
      const destination = fit.sort((a, b) => free.get(name(a.node))! - free.get(name(b.node))!)[0]
      if (destination) free.set(name(destination.node), free.get(name(destination.node))! - amount)
      return { p, amount, destination, options: fit.length }
    })
}
function Capacity({ data, namespace, onNavigate }: View) {
  const { nodes, pods, poddisruptionbudgets: pdbs } = data
  const [chosen, choose] = useState('')
  const [resource, setResource] = useState('')
  const [query, setQuery] = useState('')
  const live = useMemo(() => pods.rows.filter(active), [pods])
  const types = useMemo(() => {
    const keys = new Set<string>()
    const scan = (obj: Obj) =>
      Object.keys(obj || {}).forEach((k) => {
        if (gpuKey(k)) keys.add(k)
      })
    nodes.rows.forEach((n) => {
      scan(n.status?.allocatable)
      scan(n.status?.capacity)
    })
    live.forEach((p) =>
      [...rows(p.spec?.containers), ...rows(p.spec?.initContainers)].forEach((c) => {
        scan(c.resources?.requests)
        scan(c.resources?.limits)
      }),
    )
    return [...keys].sort()
  }, [nodes, live])
  const gpu = types.includes(resource)
    ? resource
    : types.find((t) => t === 'nvidia.com/gpu') || types[0] || 'nvidia.com/gpu'
  const allNamespaces = !namespace || namespace === '*'
  const gpuPods = live.filter((p) => gpuRequest(p, gpu) > 0)
  const pending = gpuPods.filter((p) => !p.spec?.nodeName)
  const byNode = new Map<string, Obj[]>()
  for (const p of live) {
    const node = p.spec?.nodeName
    if (!node) continue
    if (!byNode.has(node)) byNode.set(node, [])
    byNode.get(node)!.push(p)
  }
  const pool: NodeRow[] = nodes.rows
    .map((node) => {
      const total = quantity(node.status?.allocatable?.[gpu])
      const list = byNode.get(name(node)) || []
      const used = list.reduce((total, p) => total + gpuRequest(p, gpu), 0)
      return { node, total, pods: list, used, state: nodeStatus(node), free: Math.max(0, total - used) }
    })
    .filter((n) => n.total || n.used || quantity(n.node.status?.capacity?.[gpu]))
  const selected =
    pool.find((n) => name(n.node) === chosen) || pool.find((n) => n.used && n.state === 'Eligible') || pool[0]
  const valid =
    allNamespaces &&
    current(nodes) &&
    current(pods) &&
    nodes.rows.length > 0 &&
    !pool.some((n) => n.used > n.total) &&
    !gpuPods.some((p) => p.spec?.nodeName && !pool.some((n) => name(n.node) === p.spec.nodeName))
  const sum = (list: Obj[]) => list.reduce((n, p) => n + gpuRequest(p, gpu), 0)
  const total = pool.reduce((n, x) => n + x.total, 0)
  const untainted = pool.filter((n) => n.state === 'Eligible')
  const free = untainted.reduce((n, x) => n + x.free, 0)
  const movers = selected?.pods.filter((p) => !staticPod(p)) || []
  const evict = movers.filter((p) => gpuRequest(p, gpu) > 0)
  const remain = pool.filter((n) => n !== selected)
  const placements = valid ? simulate(remain, [...evict, ...pending], gpu) : []
  const projected =
    remain.filter((n) => n.state === 'Eligible').reduce((n, x) => n + x.free, 0) -
    placements.filter((x) => x.destination?.state === 'Eligible').reduce((n, x) => n + x.amount, 0)
  const unmatched = placements.filter((x) => !x.destination)
  const affected = pdbs.rows
    .map((b) => {
      const matched = movers.filter(
        (p) => ns(p) === ns(b) && selectedBy(p, b.spec?.selector, b.apiVersion === 'policy/v1'),
      )
      const allowed =
        b.status?.observedGeneration != null && b.status.observedGeneration !== b.metadata?.generation
          ? undefined
          : b.status?.disruptionsAllowed
      return { b, matched, allowed }
    })
    .filter((x) => x.matched.length)
  const covered = new Set(affected.flatMap((x) => x.matched.map(ident)))
  const displayed = pool.filter((n) => searchFor(query, name(n.node), n.state, ...n.pods.map((p) => key(p))))
  return (
    <>
      <div className="dg-row">
        <div className="dg-eyebrow">
          <Cpu />
          GPU requests · {gpu}
        </div>
        {types.length > 1 && (
          <select
            aria-label="GPU extended resource"
            value={gpu}
            onChange={(e) => {
              setResource(e.target.value)
              choose('')
            }}
          >
            {types.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        )}
        <Tag>Read-only simulation</Tag>
      </div>
      <Stats
        entries={[
          ['Allocatable GPUs', result(nodes, total), result(nodes, pool.length) + ' GPU nodes'],
          [
            'Bound requests',
            result(pods, sum(gpuPods) - sum(pending)),
            allNamespaces ? 'Active pods' : 'In ' + namespace,
          ],
          [
            'Pending requests',
            result(pods, sum(pending)),
            result(pods, pending.length) + ' unbound pods',
            pending.length ? 'warn' : '',
          ],
          ['Free now', valid ? free : '—', 'Ready, uncordoned, untainted', valid && free === 0 ? 'warn' : ''],
        ]}
      />
      {!valid && (
        <Message warn>
          {!allNamespaces
            ? 'Select all namespaces to account for other workloads before simulating a drain.'
            : 'Headroom and placement are unknown without a complete, consistent node and pod inventory.'}{' '}
          Visible requests are still shown below.
        </Message>
      )}
      {!!pool.length && (
        <div className="dg-split dg-capacity">
          <section className="dg-panel">
            <div className="dg-heading">
              <h3>
                <Server />
                GPU nodes
              </h3>
              <small>
                {displayed.length} of {pool.length}
              </small>
            </div>
            <div className="dg-inset">
              <Filter value={query} onChange={setQuery} label="Find a node or workload" />
            </div>
            <div className="dg-list">
              {displayed.map((n) => (
                <button
                  key={name(n.node)}
                  className="dg-choice"
                  aria-pressed={selected === n}
                  onClick={() => choose(name(n.node))}
                >
                  <span className="dg-row">
                    <b>{name(n.node)}</b>
                    <Tag level={n.state === 'Eligible' ? 'good' : 'warn'}>{n.state}</Tag>
                  </span>
                  <span className="dg-track">
                    <i style={{ width: Math.min(100, (n.used / Math.max(n.total, 1)) * 100) + '%' }} />
                  </span>
                  <small>
                    {result(pods, n.used)} of {n.total} requested ·{' '}
                    {n.node.metadata?.labels?.['topology.kubernetes.io/zone'] || 'Zone unknown'}
                  </small>
                </button>
              ))}
              {!displayed.length && <Empty>No matching nodes.</Empty>}
            </div>
          </section>
          {selected && (
            <section className="dg-panel">
              <div className="dg-heading">
                <h3>Simulate removing a node</h3>
                <ResourceLink nav={onNavigate} o={selected.node} type="nodes" />
              </div>
              <div className="dg-inset dg-stack">
                <div className="dg-projection">
                  <div>
                    <small>Free now</small>
                    <b>{valid ? free : '—'}</b>
                  </div>
                  <ArrowRight />
                  <div>
                    <small>After placement</small>
                    <b>{valid ? projected : '—'}</b>
                  </div>
                  <div>
                    <small>Without a fit</small>
                    <b className={unmatched.length ? 'dg-bad' : ''}>{valid ? unmatched.length : '—'}</b>
                  </div>
                </div>
                <p>
                  {result(pods, movers.length)} pods to review, including {result(pods, evict.length)}{' '}
                  requesting GPUs. {result(pods, sum(evict))} GPU units would need placement alongside{' '}
                  {result(pods, sum(pending))} pending.
                </p>
                {valid && unmatched.length > 0 && (
                  <Message warn>
                    At least one request has no candidate in this simulation. Review per-node capacity,
                    selectors and taints before maintenance.
                  </Message>
                )}
                {!!hardTaints(selected.node).length && (
                  <p>
                    Hard taints ·{' '}
                    {hardTaints(selected.node)
                      .map((t) => t.key + ':' + t.effect)
                      .join(', ')}
                  </p>
                )}
                {!!placements.length && (
                  <div>
                    <h4>Candidate placements</h4>
                    {placements.map((x) => (
                      <div className="dg-line" key={ident(x.p)}>
                        <div>
                          <ResourceLink o={x.p} nav={onNavigate} type="pods" />
                          <small>
                            {x.amount} GPU · {pending.includes(x.p) ? 'Pending' : 'Moving'}
                          </small>
                        </div>
                        <Tag level={x.destination ? '' : 'bad'}>
                          {x.destination ? name(x.destination.node) : 'No fit'}
                        </Tag>
                      </div>
                    ))}
                  </div>
                )}
                <div>
                  <h4>
                    <ShieldCheck />
                    Disruption budget review
                  </h4>
                  {!current(pdbs) || !current(pods) ? (
                    <p>Budget coverage is unknown for this selection.</p>
                  ) : (
                    <>
                      {!affected.length && <p>No matching disruption budgets were found.</p>}
                      {affected.map((x) => (
                        <div key={ident(x.b)} className="dg-line">
                          <span>{key(x.b)}</span>
                          <Tag
                            level={
                              typeof x.allowed !== 'number' || x.allowed < x.matched.length ? 'warn' : ''
                            }
                          >
                            {x.matched.length} selected · {x.allowed ?? 'unknown'} allowed
                          </Tag>
                        </div>
                      ))}
                      {!!movers.length && (
                        <small>
                          {movers.length - covered.size} of {movers.length} movable pods have no matching
                          budget.
                        </small>
                      )}
                    </>
                  )}
                </div>
                <details>
                  <summary>Workloads on this node ({result(pods, selected.pods.length)})</summary>
                  {selected.pods.map((p) => (
                    <div key={ident(p)} className="dg-line">
                      <div>
                        <ResourceLink o={p} nav={onNavigate} type="pods" />
                        <small>
                          {ns(p)} · {groupFor(p)}
                          {staticPod(p) ? ' · Static or daemon' : ''}
                        </small>
                      </div>
                      <Tag>{gpuRequest(p, gpu)} GPU</Tag>
                    </div>
                  ))}
                </details>
              </div>
            </section>
          )}
        </div>
      )}
      {!pool.length && current(nodes) && (
        <Empty>No nodes advertise the selected GPU resource in this inventory.</Empty>
      )}
      {(pending.length > 0 || !valid) && (
        <section className="dg-panel">
          <div className="dg-heading">
            <h3>
              <Box />
              {valid ? 'Pending GPU workloads' : 'Visible GPU workloads'}
            </h3>
          </div>
          {(valid ? pending : gpuPods).map((p) => (
            <div className="dg-line dg-inset" key={ident(p)}>
              <div>
                <ResourceLink o={p} nav={onNavigate} type="pods" />
                <small>
                  {ns(p)} · {p.spec?.nodeName || 'Pending'} · {groupFor(p)}
                </small>
              </div>
              <Tag>{gpuRequest(p, gpu)} GPU</Tag>
            </div>
          ))}
          {!gpuPods.length && (
            <Empty>
              {pods.error ? 'Pod requests are unavailable.' : 'No GPU requests in the visible pods.'}
            </Empty>
          )}
        </section>
      )}
      <Message>
        Estimates use requested units, not utilization. Free counts exclude hard-tainted nodes. The largest
        requests are placed first, honoring node selectors and hard taints with tolerations. CPU, memory,
        affinity, volumes, topology rules and concurrent changes can prevent a fit. Budget checks cover
        visible non-daemon, non-mirror pods. No eviction or scheduling request is sent.
      </Message>
    </>
  )
}

const eventTime = (e: Obj): string =>
  e.series?.lastObservedTime || e.lastTimestamp || e.eventTime || e.metadata?.creationTimestamp || ''
const eventRef = (e: Obj): Obj => e.involvedObject || e.regarding || {}
const eventKey = (o: Obj) => (o.kind || 'Pod') + '/' + key(o)
function issue(p: Obj): string {
  if (p.metadata?.deletionTimestamp) return 'Terminating'
  const cs = [...rows(p.status?.initContainerStatuses), ...rows(p.status?.containerStatuses)]
  const waiting = cs.find((c) => c.state?.waiting)?.state?.waiting
  if (!p.spec?.nodeName && p.status?.phase === 'Pending') return 'Unschedulable'
  if (waiting) return waiting.reason || 'Waiting'
  if (p.status?.phase === 'Failed') return p.status?.reason || 'Failed'
  if (p.status?.phase === 'Succeeded') return ''
  if (!ready(p)) return cs.find((c) => c.state?.terminated)?.state?.terminated?.reason || 'Not ready'
  return ''
}
function guidance(s: string) {
  if (/OOMKilled|out of memory/i.test(s))
    return 'Compare the previous exit reason and memory limit with recent usage. Review memory growth and input size before changing limits.'
  if (/pull|invalidimage|registry/i.test(s))
    return 'Check the exact image tag, pull credentials and registry availability. Verify whether the container started before investigating API failures.'
  if (/unschedul|failedschedul|insufficient/i.test(s))
    return 'Read the scheduler message for the constrained resource. Check requests, available nodes, labels, affinity and taint tolerations before scaling.'
  if (/backoff|crash|error|failed/i.test(s))
    return 'Read the previous container logs and last exit code. Check startup configuration, mounts and the rollout revision against the last healthy replica.'
  if (/unhealthy|probe|ready|unavailable/i.test(s))
    return 'Compare readiness and startup probe results across replicas. Check the target port, dependency responses and whether a rollout is still progressing.'
  if (/terminat|kill/i.test(s))
    return 'Check rollout activity, termination grace periods and finalizers. Compare the event time with replacement pod readiness.'
  if (/mount|volume|attach/i.test(s))
    return 'Look for an unbound claim or missing volume reference, then review attachment events and zone constraints.'
  return 'Compare event timestamps, pod conditions and recent deployment changes. Check the affected container logs for the first failure in the sequence.'
}
type Incident = {
  id: string
  title: string
  namespace: string
  component: string
  deployment?: Obj
  pods: Obj[]
  events: Obj[]
  symptoms: string[]
  rank: number
}
function incidents(data: DataSet) {
  const groups = new Map<string, Incident>()
  const refs = new Map<string, Incident>()
  const namespaces = new Map<string, Obj[]>()
  const ensure = (id: string, title: string, namespace: string, component: string) => {
    if (!groups.has(id))
      groups.set(id, { id, title, namespace, component, pods: [], events: [], symptoms: [], rank: 0 })
    return groups.get(id)!
  }
  const bind = (o: Obj, g: Incident) => {
    if (o.metadata?.uid) refs.set(o.metadata.uid, g)
    refs.set(eventKey(o), g)
  }
  for (const d of data.deployments.rows) {
    const entry = ensure('deploy/' + key(d), name(d), ns(d), groupFor(d))
    entry.deployment = d
    bind(d, entry)
    if (!namespaces.has(ns(d))) namespaces.set(ns(d), [])
    namespaces.get(ns(d))!.push(d)
    const desired = d.spec?.replicas ?? 1
    const available = d.status?.availableReplicas ?? d.status?.readyReplicas ?? 0
    if (desired > available) {
      entry.symptoms.push(desired - available + ' unavailable')
      entry.rank = available ? 2 : 3
    }
    if (condition(d, 'Progressing')?.status === 'False') {
      entry.symptoms.push('Rollout stalled')
      entry.rank = 3
    }
  }
  for (const p of data.pods.rows) {
    const deployments = (namespaces.get(ns(p)) || []).filter((d) => selectedBy(p, d.spec?.selector))
    const owner = rows(p.metadata?.ownerReferences).find((r) => r.controller)
    const title =
      owner?.name || p.metadata?.labels?.['app.kubernetes.io/name'] || p.metadata?.labels?.app || name(p)
    const group =
      deployments.length === 1
        ? groups.get('deploy/' + key(deployments[0]))!
        : ensure('pod/' + ns(p) + '/' + title, title, ns(p), groupFor(p))
    group.pods.push(p)
    bind(p, group)
    const symptom = issue(p)
    if (symptom) {
      group.symptoms.push(symptom)
      group.rank = Math.max(
        group.rank,
        /error|fail|backoff|oomkilled/i.test(symptom) ? 3 : symptom === 'Terminating' ? 1 : 2,
      )
    }
  }
  for (const e of data.events.rows) {
    const ref = eventRef(e)
    if (!['Pod', 'Deployment', 'ReplicaSet', 'StatefulSet', 'DaemonSet', 'Job'].includes(ref.kind)) continue
    const namespace = ref.namespace || ns(e)
    const key = ref.kind + '/' + namespace + '/' + ref.name
    const g =
      (ref.uid ? refs.get(ref.uid) : refs.get(key)) ||
      ensure(
        'event/' + (ref.uid || key),
        ref.name || name(e),
        namespace,
        groupFor({ metadata: { name: ref.name, namespace } }),
      )
    g.events.push(e)
    if (e.type === 'Warning') {
      g.symptoms.push(e.reason || 'Warning')
      g.rank = Math.max(g.rank, 1)
    }
  }
  for (const g of groups.values()) {
    g.events.sort((a, b) => eventTime(b).localeCompare(eventTime(a)))
    g.pods.sort((a, b) => Number(!!issue(b)) - Number(!!issue(a)))
    g.symptoms = [...new Set(g.symptoms)]
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.rank - a.rank ||
      eventTime(b.events[0] || {}).localeCompare(eventTime(a.events[0] || {})) ||
      a.title.localeCompare(b.title),
  )
}
function Logs({ p, clusterId, refresh }: { p: Obj; clusterId: string; refresh: number }) {
  const containers = [...rows(p.spec?.containers), ...rows(p.spec?.initContainers)]
  const [container, setContainer] = useState(containers[0]?.name || '')
  const [previous, setPrevious] = useState(false)
  const [show, setShow] = useState(false)
  const [rev, setRev] = useState(0)
  const [text, setText] = useState<string>()
  const [error, setError] = useState('')
  const namespace = ns(p),
    pod = name(p)
  useEffect(() => {
    if (!show) return
    let active = true
    setText(undefined)
    setError('')
    call(clusterId, 'logs', {
      name: pod,
      namespace,
      container: container || undefined,
      previous,
      timestamps: true,
      tail: 100,
    })
      .then((r) => {
        if (active) setText(r.text || 'No log lines returned.')
      })
      .catch((e) => {
        if (active) setError(errorText(e))
      })
    return () => {
      active = false
    }
  }, [clusterId, namespace, pod, container, previous, rev, refresh, show])
  return (
    <div className="dg-stack">
      <div className="dg-row">
        <button onClick={() => setShow(!show)}>
          <Terminal />
          {show ? 'Hide logs' : 'View last 100 lines'}
        </button>
        {show && (
          <>
            <select
              aria-label="Log container"
              value={container}
              onChange={(e) => setContainer(e.target.value)}
            >
              {containers.map((c) => (
                <option key={c.name}>{c.name}</option>
              ))}
            </select>
            <label>
              <input type="checkbox" checked={previous} onChange={(e) => setPrevious(e.target.checked)} />{' '}
              Previous
            </label>
            <button title="Reload logs" aria-label="Reload logs" onClick={() => setRev((v) => v + 1)}>
              <RefreshCw />
            </button>
          </>
        )}
      </div>
      {show &&
        (error ? <Message warn>{error}</Message> : <pre className="dg-logs">{text ?? 'Loading logs…'}</pre>)}
    </div>
  )
}
function Signals({ data, onNavigate, clusterId, refresh }: View) {
  const [component, setComponent] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [focus, setFocus] = useState('')
  const [issuesOnly, setIssuesOnly] = useState(true)
  const groups = useMemo(() => incidents(data), [data])
  const alerts = groups.filter((g) => g.rank)
  const shown = groups.filter(
    (g) =>
      (!issuesOnly || g.rank) &&
      (!component || g.component === component) &&
      searchFor(query, g.title, g.namespace, ...g.symptoms, ...g.pods.map(name)),
  )
  const g = shown.find((v) => v.id === selected) || shown[0]
  const pod = g?.pods.find((p) => ident(p) === focus) || g?.pods[0]
  const alertCount = Object.values(data).every(current) ? String(alerts.length) : alerts.length + '+'
  const latest = g?.events.find((e) => e.type === 'Warning')
  const cause = [
    pod && issue(pod),
    latest?.reason,
    latest?.message,
    ...rows(pod?.status?.containerStatuses).map((c) => c.lastState?.terminated?.reason),
  ].join(' ')
  return (
    <>
      <Stats
        entries={[
          ['Groups to review', alertCount, 'Current issues or warnings', alerts.length ? 'warn' : ''],
          [
            'Pods not ready',
            result(data.pods, data.pods.rows.filter((p) => active(p) && !ready(p)).length),
            'Excludes completed pods',
          ],
          [
            'Short deployments',
            result(
              data.deployments,
              data.deployments.rows.filter(
                (d) =>
                  (d.spec?.replicas ?? 1) > (d.status?.availableReplicas ?? d.status?.readyReplicas ?? 0),
              ).length,
            ),
            'Below desired availability',
          ],
          [
            'Warning events',
            result(data.events, data.events.rows.filter((e) => e.type === 'Warning').length),
            'Retained event records',
          ],
        ]}
      />
      <div className="dg-toolbar">
        <Filter value={query} onChange={setQuery} label="Search workloads, pods or reasons" />
        <select
          aria-label="Workload component"
          value={component}
          onChange={(e) => setComponent(e.target.value)}
        >
          <option value="">All components</option>
          {components.map((c) => (
            <option value={c} key={c}>
              {c} ({groups.filter((g) => g.component === c && (!issuesOnly || g.rank)).length})
            </option>
          ))}
        </select>
        <label>
          <input type="checkbox" checked={issuesOnly} onChange={(e) => setIssuesOnly(e.target.checked)} />{' '}
          Needs review
        </label>
      </div>
      {!g ? (
        <Empty>
          {issuesOnly ? 'No issues match the visible data and current filters.' : 'No matching workloads.'}
          <button
            onClick={() => {
              setIssuesOnly(false)
              setComponent('')
              setQuery('')
            }}
          >
            Show all workloads
          </button>
        </Empty>
      ) : (
        <div className="dg-split">
          <section className="dg-panel">
            <div className="dg-heading">
              <h3>
                <Activity />
                Workload groups
              </h3>
              <small>{shown.length} shown</small>
            </div>
            <div className="dg-list">
              {shown.map((v) => (
                <button
                  key={v.id}
                  className="dg-choice"
                  aria-pressed={g === v}
                  onClick={() => {
                    setSelected(v.id)
                    setFocus('')
                  }}
                >
                  <span className="dg-row">
                    <b>{v.title}</b>
                    <ChevronRight />
                  </span>
                  <small>
                    {v.namespace} · {v.component}
                  </small>
                  <span className="dg-tags">
                    {v.symptoms.length ? (
                      v.symptoms.slice(0, 3).map((s) => (
                        <Tag level={v.rank === 3 ? 'bad' : 'warn'} key={s}>
                          {s}
                        </Tag>
                      ))
                    ) : (
                      <Tag>No active signal</Tag>
                    )}
                  </span>
                </button>
              ))}
            </div>
          </section>
          <section className="dg-panel">
            <div className="dg-heading">
              <h3>{g.title}</h3>
              {g.deployment ? (
                <ResourceLink nav={onNavigate} o={g.deployment} type="deployments">
                  Deployment
                </ResourceLink>
              ) : (
                <Tag>{g.component}</Tag>
              )}
            </div>
            <div className="dg-stack dg-inset">
              <div className="dg-row">
                <span>
                  {g.namespace} · {g.component}
                </span>
                <small>
                  {result(data.pods, g.pods.filter(ready).length)} of {result(data.pods, g.pods.length)} ready
                </small>
              </div>
              {!!g.rank && (
                <Message>
                  <b>What to check</b>
                  <p>{guidance(cause + ' ' + g.symptoms.join(' '))}</p>
                </Message>
              )}
              {pod && (
                <>
                  <div className="dg-row">
                    <select
                      className="dg-flex"
                      aria-label="Affected pod"
                      value={ident(pod)}
                      onChange={(e) => setFocus(e.target.value)}
                    >
                      {g.pods.map((p) => (
                        <option key={ident(p)} value={ident(p)}>
                          {name(p)} · {issue(p) || p.status?.phase || 'Unknown'}
                        </option>
                      ))}
                    </select>
                    <ResourceLink nav={onNavigate} o={pod} type="pods">
                      Pod details
                    </ResourceLink>
                  </div>
                  <small>
                    {pod.spec?.nodeName || 'No node assigned'} ·{' '}
                    {rows(pod.status?.containerStatuses).reduce((sum, c) => sum + (c.restartCount || 0), 0)}{' '}
                    container restarts
                  </small>
                  {condition(pod, 'PodScheduled')?.message && (
                    <p>{condition(pod, 'PodScheduled')?.message}</p>
                  )}
                  <Logs key={ident(pod)} p={pod} clusterId={clusterId} refresh={refresh} />
                </>
              )}
              <h4>Event timeline</h4>
              {!g.events.length && (
                <small>
                  {data.events.error ? 'Event access unavailable.' : 'No matching events were retained.'}
                </small>
              )}
              <div className="dg-timeline">
                {g.events.map((e) => (
                  <div className={'dg-event' + (e.type === 'Warning' ? ' dg-watch' : '')} key={ident(e)}>
                    <div className="dg-row">
                      <b>
                        {e.reason || e.type}{' '}
                        {(e.series?.count || e.count || 1) > 1 && '× ' + (e.series?.count || e.count)}
                      </b>
                      <small title={eventTime(e)}>{ago(eventTime(e))} ago</small>
                    </div>
                    <p>{e.message || e.note}</p>
                    <small>
                      {eventRef(e).kind} · {eventRef(e).name}
                    </small>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>
      )}
      <Message>
        Pods are grouped by a unique deployment selector in the same namespace, then by owner or app label.
        Events are matched by object UID when available. Component names are inferred from metadata. These
        observations do not establish a root cause.
      </Message>
    </>
  )
}

function Topology({ data, onNavigate }: View) {
  const { services, pods } = data
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [focus, setFocus] = useState('')
  const [onlyGaps, setOnlyGaps] = useState(false)
  const [podQuery, setPodQuery] = useState('')
  const links = useMemo(() => {
    const bySpace = new Map<string, Obj[]>()
    for (const p of pods.rows.filter(active)) {
      if (!bySpace.has(ns(p))) bySpace.set(ns(p), [])
      bySpace.get(ns(p))!.push(p)
    }
    return services.rows
      .map((s) => {
        const spec = s.spec || {}
        const selector = pairs(spec.selector)
        const automatic = spec.type !== 'ExternalName' && selector.length > 0
        const targets = automatic
          ? (bySpace.get(ns(s)) || []).filter((p) => matches(p.metadata?.labels, spec.selector))
          : []
        const serving = targets.filter(ready).length
        const status = !automatic
          ? spec.type === 'ExternalName'
            ? 'External DNS'
            : 'No selector'
          : !current(pods)
            ? 'Partial view'
            : !targets.length
              ? 'No matches'
              : !serving
                ? 'None ready'
                : serving < targets.length
                  ? 'Degraded'
                  : 'Ready'
        return {
          s,
          selector,
          automatic,
          targets,
          serving,
          status,
          gap: automatic && current(pods) && (!targets.length || serving < targets.length),
        }
      })
      .sort((a, b) => Number(b.gap) - Number(a.gap) || key(a.s).localeCompare(key(b.s)))
  }, [services, pods])
  const shown = links.filter(
    (l) => (!onlyGaps || l.gap) && searchFor(query, key(l.s), ...l.selector, ...l.targets.map(name)),
  )
  const l = shown.find((x) => key(x.s) === selected) || shown[0]
  const targets =
    l?.targets.filter((p) => searchFor(podQuery, name(p), p.spec?.nodeName, p.status?.podIP)) || []
  const pod = targets.find((p) => key(p) === focus) || targets[0]
  const others = pod ? links.filter((x) => x !== l && x.targets.includes(pod)) : []
  const select = (s: Obj) => {
    setSelected(key(s))
    setFocus('')
    setPodQuery('')
  }
  return (
    <>
      <Stats
        entries={[
          ['Services', result(services, links.length), 'In current scope'],
          [
            'Selector based',
            result(services, links.filter((x) => x.automatic).length),
            'Automatic pod matching',
          ],
          [
            'Selected pods',
            services.error || pods.error ? '—' : new Set(links.flatMap((x) => x.targets.map(ident))).size,
            'Distinct active pods',
          ],
          [
            'Readiness gaps',
            current(pods) ? result(services, links.filter((l) => l.gap).length) : '—',
            'Missing or unready pods',
            links.some((l) => l.gap) ? 'warn' : '',
          ],
        ]}
      />
      <div className="dg-toolbar">
        <Filter value={query} onChange={setQuery} label="Find a service, label or pod" />
        <label>
          <input type="checkbox" checked={onlyGaps} onChange={(e) => setOnlyGaps(e.target.checked)} />{' '}
          Readiness gaps only
        </label>
      </div>
      {l ? (
        <div className="dg-split dg-topology">
          <section className="dg-panel">
            <div className="dg-heading">
              <h3>
                <Network />
                Services
              </h3>
              <small>{shown.length} shown</small>
            </div>
            <div className="dg-list">
              {shown.map((x) => (
                <button
                  key={key(x.s)}
                  className="dg-choice"
                  aria-pressed={l === x}
                  onClick={() => select(x.s)}
                >
                  <span className="dg-row">
                    <b>{name(x.s)}</b>
                    <Tag level={x.gap ? 'warn' : x.status === 'Ready' ? 'good' : ''}>{x.status}</Tag>
                  </span>
                  <small>
                    {ns(x.s)} ·{' '}
                    {x.automatic
                      ? pods.error
                        ? 'Targets unknown'
                        : x.serving + '/' + x.targets.length + ' ready'
                      : x.s.spec?.type || 'Service'}
                  </small>
                </button>
              ))}
            </div>
          </section>
          <section className="dg-panel">
            <div className="dg-heading">
              <h3>
                <GitBranch />
                Selector map
              </h3>
              <small>{ns(l.s)}</small>
            </div>
            <div className="dg-map">
              <div className="dg-service">
                <div className="dg-row">
                  <ResourceLink o={l.s} type="services" nav={onNavigate} />
                  <Tag>{l.s.spec?.type || 'ClusterIP'}</Tag>
                </div>
                <small>{l.s.spec?.externalName || l.s.spec?.clusterIP || 'No cluster IP'}</small>
                <div className="dg-tags">
                  {rows(l.s.spec?.ports).map((p, i) => (
                    <Tag key={i}>
                      {p.port} → {p.targetPort ?? p.port}/{p.protocol || 'TCP'}
                    </Tag>
                  ))}
                </div>
              </div>
              {l.automatic && (
                <>
                  <div className="dg-connector" />
                  <div className="dg-match">
                    {l.selector.map((s) => (
                      <code key={s}>{s}</code>
                    ))}
                  </div>
                  <div className="dg-connector" />
                </>
              )}
              {l.automatic ? (
                <div className="dg-targets">
                  <div className="dg-row">
                    <strong>{result(pods, l.targets.length)} matching pods</strong>
                    {l.targets.length > 5 && (
                      <Filter value={podQuery} onChange={setPodQuery} label="Find a pod or node" />
                    )}
                  </div>
                  <div className="dg-pods">
                    {targets.map((p) => (
                      <button key={key(p)} aria-pressed={p === pod} onClick={() => setFocus(key(p))}>
                        <Box />
                        <span>
                          {name(p)}
                          <small>{issue(p) || p.status?.phase || 'Unknown'}</small>
                        </span>
                        <i className={ready(p) ? 'dg-up' : ''} />
                      </button>
                    ))}
                  </div>
                  {!targets.length && (
                    <Empty>
                      {!current(pods)
                        ? 'Pod matches cannot be verified.'
                        : podQuery
                          ? 'No pods match the search.'
                          : 'No active pod in this namespace matches every label.'}
                    </Empty>
                  )}
                </div>
              ) : (
                <Message>
                  {l.s.spec?.type === 'ExternalName'
                    ? 'This service resolves through DNS and has no automatic pod selector.'
                    : 'This service has no pod selector. Inspect its EndpointSlices to identify manually configured backends.'}
                </Message>
              )}
            </div>
            {pod && (
              <div className="dg-inset dg-stack">
                <div className="dg-row">
                  <ResourceLink o={pod} nav={onNavigate} type="pods" />
                  <Tag level={ready(pod) ? 'good' : 'warn'}>
                    {ready(pod) ? 'Ready' : issue(pod) || 'Not ready'}
                  </Tag>
                </div>
                <p>
                  {pod.spec?.nodeName || 'Unassigned'} · {pod.status?.podIP || 'No pod IP'} · {groupFor(pod)}
                </p>
                {others.length > 0 && (
                  <div className="dg-tags">
                    <small>Also selected by</small>
                    {others.map((v) => (
                      <button
                        key={key(v.s)}
                        className="dg-link"
                        onClick={() => {
                          setQuery('')
                          setOnlyGaps(false)
                          select(v.s)
                          setFocus(key(pod))
                        }}
                      >
                        {name(v.s)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      ) : (
        <Empty>
          {services.error ? 'Service inventory is unavailable.' : 'No services match these filters.'}
          {(query || onlyGaps) && (
            <button
              onClick={() => {
                setQuery('')
                setOnlyGaps(false)
              }}
            >
              Clear filters
            </button>
          )}
        </Empty>
      )}
      <Message>
        Each connection represents an exact, same-namespace label match. Readiness comes from pod conditions.
        This map does not verify EndpointSlice membership, network policy, DNS or actual traffic.
      </Message>
    </>
  )
}
