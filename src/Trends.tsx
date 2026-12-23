import { useState } from 'react'
type Point = { at: number; cores: number; memory: number; count: number }
const storage = new Map<string, Point[]>()
const inGiB = (s: string) => {
  const x = parseFloat(s) || 0
  return (
    x *
    ({ Ki: 1 / 1048576, Mi: 1 / 1024, Gi: 1, Ti: 1024, K: 1e3 / 2 ** 30, M: 1e6 / 2 ** 30, G: 1e9 / 2 ** 30 }[
      String(s).replace(/[\d.]/g, '')
    ] || 1 / 2 ** 30)
  )
}
const inCores = (s: string) => {
  const x = parseFloat(s) || 0
  return x * (s?.endsWith('n') ? 1e-9 : s?.endsWith('u') ? 1e-6 : s?.endsWith('m') ? 1e-3 : 1)
}
export function recordUsage(key: string, metrics: any) {
  const usage = (metrics.pods || [])
    .flatMap((p: any) => p.containers || [])
    .map((c: any) => c.usage)
    .filter(Boolean)
  if (!usage.length) return
  const at = Date.now()
  const points = (storage.get(key) || []).filter((p) => at - p.at < 3600000)
  if (points.length && at - points[points.length - 1].at < 3000) return
  const point = {
    at,
    cores: usage.reduce((s: number, u: any) => s + inCores(u.cpu), 0),
    memory: usage.reduce((s: number, u: any) => s + inGiB(u.memory), 0),
    count: metrics.pods.length,
  }
  storage.delete(key)
  if (storage.size >= 40) storage.delete(storage.keys().next().value!)
  storage.set(key, [...points.slice(-239), point])
}
const time = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
export function Trends({ scope }: { scope: string }) {
  const [minutes, setMinutes] = useState(15),
    [index, setIndex] = useState(-1)
  const points = (storage.get(scope) || []).filter((p) => Date.now() - p.at <= minutes * 60000)
  if (!points.length)
    return <div className="empty">No pod metrics yet. Refresh the overview to collect usage samples.</div>
  const first = points[0],
    last = points[points.length - 1],
    picked = points[index] || last
  const peak = (key: 'cores' | 'memory') => Math.max(...points.map((s) => s[key]), 0.00001)
  const x = (p: Point) => (points.length > 1 ? ((p.at - first.at) / (last.at - first.at)) * 600 : 300)
  const y = (p: Point, key: 'cores' | 'memory') => 125 - (p[key] / peak(key)) * 115
  return (
    <div className="trend-chart">
      <div className="trend-tools">
        <b>{picked.cores.toFixed(2)} cores</b>
        <b>{picked.memory.toFixed(2)} GiB</b>
        <select
          title="History range"
          value={minutes}
          onChange={(e) => {
            setIndex(-1)
            setMinutes(+e.target.value)
          }}
        >
          {[5, 15, 30, 60].map((m) => (
            <option value={m} key={m}>
              {m}m
            </option>
          ))}
        </select>
      </div>
      <svg
        viewBox="0 0 600 130"
        preserveAspectRatio="none"
        role="img"
        aria-label="Pod CPU and memory samples during this browser session"
        onPointerLeave={() => setIndex(-1)}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect(),
            pos = ((e.clientX - rect.left) / rect.width) * 600
          setIndex(
            points.reduce((a, p, i) => (Math.abs(x(p) - pos) < Math.abs(x(points[a]) - pos) ? i : a), 0),
          )
        }}
      >
        {[10, 48, 86, 125].map((n) => (
          <line key={n} x1="0" y1={n} x2="600" y2={n} stroke="var(--line)" />
        ))}
        <line x1={x(picked)} x2={x(picked)} y1="0" y2="130" stroke="var(--muted)" strokeDasharray="4 5" />
        {(['cores', 'memory'] as const).map((k, i) => (
          <g key={k}>
            <polyline
              points={points.map((p) => x(p) + ',' + y(p, k)).join(' ')}
              fill="none"
              stroke={i ? '#8c96e7' : '#14ae98'}
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
            <circle cx={x(picked)} cy={y(picked, k)} r="4" fill={i ? '#8c96e7' : '#14ae98'} />
          </g>
        ))}
      </svg>
      <div className="trend-labels">
        <span>{time(first.at)}</span>
        <b>
          {time(picked.at)} · {picked.count} pods
        </b>
        <span>{time(last.at)}</span>
      </div>
      <small>
        {points.length < 2
          ? 'Enable auto refresh for a live trend.'
          : points.length + ' in-session samples · each series is scaled to its peak.'}
      </small>
    </div>
  )
}
