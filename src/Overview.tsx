import { useEffect, useState } from 'react'
import { ArrowRight, Box, Boxes, CircleCheck, Clock3, Cpu, Layers, Server, TriangleAlert } from 'lucide-react'
import { call, errorText, ago } from './api'
import { reportEditorState } from './editor'
import { recordUsage, Trends } from './Trends'
type Row = Record<string, any>
type Nav = (page: string, name?: string) => void
const cpu = (s: string) => {
  const x = parseFloat(s) || 0
  return x * (s?.endsWith('n') ? 1e-9 : s?.endsWith('u') ? 1e-6 : s?.endsWith('m') ? 1e-3 : 1)
}
const mem = (s: string) => {
  const x = parseFloat(s) || 0
  return (
    x *
    ({
      Ki: 1 / 1048576,
      Mi: 1 / 1024,
      Gi: 1,
      Ti: 1024,
      K: 1000 / 2 ** 30,
      M: 1e6 / 2 ** 30,
      G: 1e9 / 2 ** 30,
    }[String(s).replace(/[\d.]/g, '')] || 1 / 2 ** 30)
  )
}
const total = (arr: Row[], fn: (x: Row) => number) => arr.reduce((s, x) => s + fn(x), 0)
const percent = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0)
const rel = (o: Row) => o.lastTimestamp || o.eventTime || o.metadata?.creationTimestamp
const phase = (p: Row) =>
  p.status?.phase === 'Running'
    ? p.status?.conditions?.some((c: Row) => c.type === 'Ready' && c.status === 'True')
      ? 'Ready'
      : 'Not ready'
    : p.status?.phase || 'Unknown'
function History({
  metrics,
  nodes,
  pods,
  go,
  historyKey,
}: {
  historyKey: string
  metrics: any
  nodes: Row[]
  pods: Row[]
  go: Nav
}) {
  const [selected, setSelected] = useState<number>()
  const [trend, setTrend] = useState(false)
  const byNode = Object.fromEntries((metrics.nodes || []).map((n: Row) => [n.metadata.name, n.usage]))
  const byPod = Object.fromEntries(
    (metrics.pods || []).map((p: Row) => [p.metadata.namespace + '/' + p.metadata.name, p.containers]),
  )
  const isNode = nodes.length > 0 && Object.keys(byNode).length > 0
  const series = isNode
    ? nodes
        .filter((n) => byNode[n.metadata.name])
        .map((n) => ({
          x: n.metadata.name,
          key: 'nodes',
          a: percent(cpu(byNode[n.metadata.name].cpu), cpu(n.status.allocatable?.cpu)),
          b: percent(mem(byNode[n.metadata.name].memory), mem(n.status.allocatable?.memory)),
        }))
    : pods
        .filter((p) => byPod[p.metadata.namespace + '/' + p.metadata.name])
        .map((p) => {
          const containers = byPod[p.metadata.namespace + '/' + p.metadata.name]
          return {
            x: p.metadata.namespace + '/' + p.metadata.name,
            key: 'pods',
            a: Math.round(total(containers, (c) => cpu(c.usage.cpu)) * 1000),
            b: Math.round(total(containers, (c) => mem(c.usage.memory)) * 1024),
          }
        })
        .sort((a, b) => b.a - a.a)
  const rows = series.slice(0, 24),
    maxA = isNode ? 100 : Math.max(...rows.map((r) => r.a), 1),
    maxB = isNode ? 100 : Math.max(...rows.map((r) => r.b), 1)
  const sel = selected === undefined ? null : rows[selected]
  return (
    <section className="surface usage-panel">
      <div className="panel-top">
        <h2>{trend ? 'Pod usage trend' : isNode ? 'Node utilization' : 'Pod resource usage'}</h2>
        <div className="legend">
          {!trend && (
            <>
              <span>
                <i />
                CPU{isNode ? '' : ' · m'}
              </span>
              <span>
                <i />
                Memory{isNode ? '' : ' · MiB'}
              </span>
            </>
          )}
          <button className="trend-link" onClick={() => setTrend(!trend)}>
            {trend ? 'Snapshot' : 'History'}
          </button>
        </div>
      </div>
      {trend ? (
        <Trends scope={historyKey} />
      ) : rows.length ? (
        <>
          <div className="bar-chart">
            <div className="scale">
              {[100, 75, 50, 25, 0].map((v) => (
                <span key={v}>{isNode ? v + '%' : Math.round((maxA * v) / 100) + 'm'}</span>
              ))}
            </div>
            <div className="bars">
              {rows.map((r, i) => (
                <button
                  key={i}
                  onMouseEnter={() => setSelected(i)}
                  onMouseLeave={() => setSelected(undefined)}
                  onFocus={() => setSelected(i)}
                  onBlur={() => setSelected(undefined)}
                  aria-label={r.x}
                  onClick={() => go(r.key, r.x)}
                >
                  <i style={{ height: Math.max(0.8, Math.min(100, (r.a / maxA) * 100)) + '%' }} />
                  <i style={{ height: Math.max(0.8, Math.min(100, (r.b / maxB) * 100)) + '%' }} />
                  <small>
                    {i % Math.max(1, Math.ceil(rows.length / 9)) === 0 ? String(i + 1).padStart(2, '0') : ''}
                  </small>
                </button>
              ))}
            </div>
          </div>
          <p className="bar-detail">
            {sel ? (
              <>
                <b>{sel.x}</b> · {sel.a}
                {isNode ? '%' : 'm'} CPU · {sel.b}
                {isNode ? '%' : ' MiB'} memory
              </>
            ) : isNode ? (
              'CPU and memory as a share of allocatable capacity · ' + rows.length + ' nodes'
            ) : (
              'Top ' + rows.length + ' pods by CPU · each scale uses its own maximum'
            )}
          </p>
        </>
      ) : (
        <div className="empty">
          <Cpu />
          <b>Usage unavailable</b>
          <span>The metrics API returned no accessible samples.</span>
        </div>
      )}
    </section>
  )
}
export default function Overview({
  clusterId,
  namespace,
  refresh,
  onNavigate: go,
}: {
  clusterId: string
  namespace: string
  refresh: number
  onNavigate: Nav
}) {
  const [d, setD] = useState<Record<string, any>>({}),
    [err, setErr] = useState<Record<string, string>>({}),
    [ready, setReady] = useState(false)
  useEffect(() => {
    let valid = true
    const jobs = ['pods', 'deployments', 'nodes', 'events', 'metrics'].map(async (k) => {
      try {
        const r = await call(
          clusterId,
          k === 'metrics' ? 'metrics' : 'list',
          k === 'metrics'
            ? { namespace: namespace || undefined }
            : {
                resource: k,
                namespace: k === 'nodes' ? undefined : namespace || undefined,
                limit: k === 'events' ? 500 : 2000,
              },
        )
        if (!valid) return
        if (k === 'metrics') recordUsage(clusterId + '/' + namespace, r)
        setD((old) => ({ ...old, [k]: k === 'metrics' ? r : r.items }))
        setErr((old) => ({ ...old, [k]: r.truncated ? 'Partial list shown.' : '' }))
      } catch (e) {
        if (valid) {
          setD((old) => ({ ...old, [k]: undefined }))
          setErr((old) => ({ ...old, [k]: errorText(e) }))
        }
      }
    })
    Promise.allSettled(jobs).then(() => {
      if (valid) setReady(true)
    })
    return () => {
      valid = false
    }
  }, [clusterId, namespace, refresh])
  useEffect(() => {
    if (clusterId === 'demo' && ready && d.pods && d.nodes) reportEditorState('sampleReady')
  }, [clusterId, ready, d.pods, d.nodes, refresh])
  const pods: Row[] = d.pods || [],
    nodes: Row[] = d.nodes || [],
    events: Row[] = [...(d.events || [])].sort((a, b) => Date.parse(rel(b)) - Date.parse(rel(a))),
    deploys: Row[] = d.deployments || []
  const readyNodes = nodes.filter((n) =>
    n.status?.conditions?.some((c: Row) => c.type === 'Ready' && c.status === 'True'),
  ).length
  const good = pods.filter((p) => phase(p) === 'Ready').length,
    pending = pods.filter((p) => phase(p) === 'Pending').length,
    completed = pods.filter((p) => phase(p) === 'Succeeded').length,
    bad = pods.length - good - pending - completed
  const buckets = [
    ['Ready', good, '#10b399'],
    ['Pending', pending, '#f2ac46'],
    ['Not ready / failed', bad, '#f26b68'],
    ['Completed', completed, '#8594ba'],
  ] as const
  const gpu = total(nodes, (n) => Number(n.status?.allocatable?.['nvidia.com/gpu'] || 0)),
    assigned = total(pods, (p) =>
      p.spec?.nodeName && !['Succeeded', 'Failed'].includes(p.status?.phase)
        ? total(p.spec?.containers || [], (c) =>
            Number(c.resources?.requests?.['nvidia.com/gpu'] ?? c.resources?.limits?.['nvidia.com/gpu'] ?? 0),
          )
        : 0,
    )
  const restart = total(pods, (p) =>
      total(p.status?.containerStatuses || [], (c) => Number(c.restartCount) || 0),
    ),
    healthy = deploys.filter((w) => (w.status?.readyReplicas || 0) >= (w.spec?.replicas ?? 1)).length
  let acc = 0
  const cards = [
    {
      name: 'Pods',
      icon: Box,
      show: d.pods,
      val: pods.length,
      sub: good + ' ready',
      page: 'pods',
      color: 'jade',
    },
    {
      name: 'Deployments',
      icon: Boxes,
      show: d.deployments,
      val: deploys.length,
      sub: healthy + ' available',
      page: 'deployments',
      color: 'violet',
    },
    {
      name: 'Nodes',
      icon: Server,
      show: d.nodes,
      val: nodes.length,
      sub: readyNodes + ' ready',
      page: 'nodes',
      color: 'sky',
    },
    {
      name: gpu ? 'GPU requests' : 'Restarts',
      icon: gpu ? Cpu : Layers,
      show: d.pods,
      val: gpu ? assigned : restart,
      sub: gpu ? (namespace ? 'In namespace' : gpu + ' allocatable GPUs') : 'Current pods',
      page: gpu ? 'capacity' : 'signals',
      color: 'amber',
    },
  ]
  const errors = Object.entries(err).filter(([, s]) => s)
  return (
    <div className="overview">
      {errors.length > 0 && (
        <details className="warning">
          <summary>
            {errors.length} data {errors.length === 1 ? 'source is' : 'sources are'} limited ·{' '}
            {errors.map(([k]) => k).join(', ')}
          </summary>
          {errors.map(([k, s]) => (
            <p key={k}>
              {k} — {s}
            </p>
          ))}
        </details>
      )}
      <div className="statgrid">
        {cards.map(({ name, icon: Icon, val, show, sub, page, color }) => (
          <button key={name} className="surface stat" onClick={() => go(page)}>
            <span className={'stat-icon ' + color}>
              <Icon size={18} />
            </span>
            <div>
              <span>{name}</span>
              <div className="statval">
                <strong>{show ? val : ready ? '—' : '…'}</strong>
                <small>{show ? sub : ready ? 'Unavailable' : 'Loading'}</small>
              </div>
            </div>
          </button>
        ))}
      </div>
      <div className="split chart-row">
        <History
          historyKey={clusterId + '/' + namespace}
          metrics={d.metrics || {}}
          nodes={nodes}
          pods={pods}
          go={go}
        />
        <section className="surface">
          <div className="panel-top">
            <h2>Pod health</h2>
            <button className="link" onClick={() => go('pods')}>
              Pods <ArrowRight />
            </button>
          </div>
          <div className="donut-block">
            <div className="ring">
              <svg viewBox="0 0 120 120">
                <circle cx="60" cy="60" r="51" fill="none" stroke="var(--line)" strokeWidth="12" />
                {buckets.map(([k, v, c]) => {
                  let pct = (v / Math.max(pods.length, 1)) * 100,
                    off = acc
                  acc += pct
                  return v ? (
                    <circle
                      key={k}
                      cx="60"
                      cy="60"
                      r="51"
                      fill="none"
                      pathLength="100"
                      strokeWidth="12"
                      stroke={c}
                      strokeDasharray={Math.max(pct - 0.42, 0.35) + ' 100'}
                      strokeDashoffset={-off}
                      transform="rotate(-90 60 60)"
                    />
                  ) : null
                })}
              </svg>
              <div>
                <b>{d.pods && pods.length ? percent(good, pods.length) + '%' : '—'}</b>
                <small>Ready</small>
              </div>
            </div>
            <div className="donut-list">
              {buckets.map(([k, v, c]) => (
                <div key={k}>
                  <i style={{ background: c }} />
                  {k}
                  <b>{d.pods ? v : '—'}</b>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
      <div className="split lower-row">
        <section className="surface">
          <div className="panel-top">
            <h2>Workload status</h2>
            <button className="link" onClick={() => go('deployments')}>
              All deployments <ArrowRight />
            </button>
          </div>
          <div className="table-scroll">
            <table className="kd-table">
              <thead>
                <tr>
                  <th>Deployment</th>
                  <th>Replicas</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {[...deploys]
                  .sort(
                    (a, b) =>
                      (a.status?.readyReplicas || 0) -
                      (a.spec?.replicas ?? 1) -
                      ((b.status?.readyReplicas || 0) - (b.spec?.replicas ?? 1)),
                  )
                  .slice(0, 6)
                  .map((w) => {
                    const desired = w.spec?.replicas ?? 1,
                      n = w.status?.readyReplicas || 0
                    return (
                      <tr
                        key={w.metadata.uid}
                        onClick={() => go('deployments', w.metadata.namespace + '/' + w.metadata.name)}
                      >
                        <td>
                          <button className="workload-name">
                            <span>{w.metadata.name}</span>
                            <small>{w.metadata.namespace}</small>
                          </button>
                        </td>
                        <td>
                          {n} / {desired}
                        </td>
                        <td>
                          <span className={'state ' + (n >= desired ? 'connected' : 'pending')}>
                            <i />
                            {!desired ? 'Scaled down' : n >= desired ? 'Available' : 'Progressing'}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
          {!deploys.length && (
            <div className="empty">
              {d.deployments
                ? 'No deployments in scope'
                : err.deployments
                  ? 'Deployments unavailable'
                  : 'Reading deployments…'}
            </div>
          )}
        </section>
        <section className="surface">
          <div className="panel-top">
            <h2>Recent events</h2>
            <button className="link" onClick={() => go('events')}>
              View all <ArrowRight />
            </button>
          </div>
          {events.slice(0, 5).map((e) => (
            <button
              key={e.metadata.uid}
              className="event-line"
              onClick={() => go('events', e.metadata.namespace + '/' + e.metadata.name)}
            >
              {e.type === 'Warning' ? (
                <TriangleAlert className="warn-color" />
              ) : (
                <CircleCheck className="good-color" />
              )}
              <div>
                <b>{e.reason}</b>
                <p>{e.message || e.note}</p>
              </div>
              <time>{ago(rel(e))}</time>
            </button>
          ))}
          {!events.length && (
            <div className="empty">
              <Clock3 />
              {d.events ? 'No recent events' : err.events ? 'Events unavailable' : 'Reading events…'}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
