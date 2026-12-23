import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowUpRight,
  Boxes,
  Check,
  Copy,
  Download,
  ListFilter,
  LoaderCircle,
  Pause,
  Play,
  RefreshCw,
  Search,
  Square,
  Terminal,
  WrapText,
  X,
} from 'lucide-react'
import { call, errorText } from './api'
import './logs.css'

type Props = {
  clusterId: string
  namespace: string
  refresh: number
  onNavigate: (resource: string, name?: string) => void
  notify: (message: string, error?: boolean) => void
}
type Pod = {
  id: string
  name: string
  namespace: string
  workload: string
  status: string
  lookup: string
  primary: string
  containers: string[]
  other: string[]
}
type Source = { pod: Pod; container: string; index: number }
type Settings = { sources: Source[]; previous: boolean; since: string; tail: number }
type Session = Settings & { mode: 'follow' | 'snapshot' | 'paused' }
type Level = 'error' | 'warn' | 'info' | 'debug' | 'other'
type Line = {
  source: Source
  time: string
  stamp: number
  fine: string
  level: Level
  message: string
  raw: string
}
const levels: Record<Level, string> = {
  error: 'Error',
  warn: 'Warning',
  info: 'Info',
  debug: 'Debug',
  other: 'Other',
}
const colors = ['#84c8ff', '#bfa4ff', '#61d7bf', '#f7be7a', '#ffa3b8', '#c2d980']
const cap = colors.length
const displayed = 800
const sourceName = (s: Source) => s.pod.namespace + '/' + s.pod.name + '/' + s.container
const signature = (s: Settings) =>
  JSON.stringify([s.sources.map((src) => [src.pod.id, src.container]), s.since, s.tail, s.previous])
const scopeOf = (ns: string) => (['*', 'all', 'All namespaces'].includes(ns) ? '' : ns)

function podInfo(raw: Record<string, any>): Pod {
  const { name, namespace, uid, labels = {}, annotations = {}, ownerReferences = [] } = raw.metadata
  const containers = (raw.spec?.containers || []).map((c: any) => c.name)
  const preferred = annotations['kubectl.kubernetes.io/default-container']
  const other = [...(raw.spec?.initContainers || []), ...(raw.spec?.ephemeralContainers || [])].map(
    (c) => c.name,
  )
  const owner = ownerReferences.find((o: any) => o.controller) || ownerReferences[0]
  const workload =
    labels['app.kubernetes.io/name'] ||
    labels.app ||
    (owner?.kind === 'ReplicaSet' ? owner.name.replace(/-[a-z0-9]{8,10}$/, '') : owner?.name) ||
    name
  const waiting = raw.status?.containerStatuses?.find((c: any) => c.state?.waiting)?.state.waiting.reason
  const status = raw.metadata.deletionTimestamp ? 'Terminating' : waiting || raw.status?.phase || 'Unknown'
  const lookup = [name, namespace, workload, status, ...Object.entries(labels).map(([k, v]) => k + '=' + v)]
    .join(' ')
    .toLowerCase()
  return {
    id: uid || namespace + '/' + name,
    name,
    namespace,
    workload,
    status,
    lookup,
    containers,
    other,
    primary: containers.includes(preferred) ? preferred : containers[0],
  }
}

// The broker already masks common secrets. Scrub again before display, clipboard or download.
function safeText(text: string) {
  return text
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi, '[REDACTED]')
    .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [REDACTED]')
    .replace(
      /((?:password|passwd|access[_-]?key|api[_-]?key|client[_-]?secret|token|cookie|authorization)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&]+)/gi,
      '$1[REDACTED]',
    )
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[REDACTED]')
}
function parseLines(text: string, source: Source, tail: number): Line[] {
  const rows = safeText(text).split(/\r?\n/)
  if (!rows.at(-1)) rows.pop()
  let stamp = 0
  return rows.slice(-tail).map((line) => {
    const m = line.match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.(\d+))?(?:Z|[+-]\d\d:\d\d))\s(.*)$/)
    const time = m?.[1] || ''
    const raw = m?.[3] ?? line
    const fine = (m?.[2] || '').padEnd(9, '0').slice(3, 9)
    if (time) stamp = Date.parse(time) || stamp
    const tag = raw.match(/\b(fatal|panic|error|err|warning|warn|info|debug|trace)\b/i)?.[0].toLowerCase()
    const level: Level = !tag
      ? 'other'
      : tag === 'info'
        ? 'info'
        : tag.startsWith('warn')
          ? 'warn'
          : tag === 'trace' || tag === 'debug'
            ? 'debug'
            : 'error'
    const message = raw.replace(/^\[?(?:ERROR|WARN|INFO|DEBUG)\]?\s+/, '')
    return { source, time, stamp, fine, level, message, raw }
  })
}

function Highlight({ value, query }: { value: string; query: string }) {
  const offset = query ? value.toLowerCase().indexOf(query) : -1
  if (offset < 0) return <>{value}</>
  return (
    <>
      {value.slice(0, offset)}
      <mark>{value.slice(offset, offset + query.length)}</mark>
      {value.slice(offset + query.length)}
    </>
  )
}

// Keep outstanding reads bounded, including when the user switches selection mid-request.
function pool(limit: number) {
  const waiters: Array<() => void> = []
  let active = 0
  return async (job: () => Promise<void>) => {
    if (active >= limit) await new Promise<void>((resolve) => waiters.push(resolve))
    else active++
    try {
      await job()
    } finally {
      const next = waiters.shift()
      if (next) next()
      else active--
    }
  }
}

export default function LogExplorer(props: Props) {
  return <Explorer {...props} key={props.clusterId + ':' + props.namespace} />
}
function Explorer({ clusterId, namespace, refresh, notify, onNavigate }: Props) {
  const [pods, setPods] = useState<Pod[]>([])
  const [loading, setLoading] = useState(true)
  const [truncated, setTruncated] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [revision, setRevision] = useState(0)
  const [workload, setWorkload] = useState('')
  const [podQuery, setPodQuery] = useState('')
  const [chosen, setChosen] = useState<string[]>([])
  const [container, setContainer] = useState('')
  const [since, setSince] = useState('1h')
  const [tail, setTail] = useState(100)
  const [previous, setPrevious] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [checked, setChecked] = useState('')
  const [search, setSearch] = useState('')
  const [level, setLevel] = useState('')
  const [solo, setSolo] = useState<number | null>(null)
  const [wrap, setWrap] = useState(true)
  const [atEnd, setAtEnd] = useState(true)
  const [count, setCount] = useState(displayed)
  const reader = useRef<HTMLDivElement>(null)
  const schedule = useMemo(() => pool(3), [])

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError('')
    call(clusterId, 'list', { resource: 'pods', namespace: scopeOf(namespace) || undefined, limit: 2000 })
      .then((data) => {
        if (!active) return
        const next: Pod[] = (data.items || []).map(podInfo)
        next.sort((a, b) => a.name.localeCompare(b.name) || a.namespace.localeCompare(b.namespace))
        setPods(next)
        setTruncated(Boolean(data.truncated))
        const ids = new Set(next.map((p) => p.id))
        setChosen((idsBefore) => idsBefore.filter((id) => ids.has(id)))
        setWorkload((w) => (next.some((p) => p.workload === w) ? w : ''))
        setSession((current) =>
          current && current.sources.some((s) => !ids.has(s.pod.id))
            ? { ...current, mode: 'paused' }
            : current,
        )
      })
      .catch((e) => {
        if (active) setLoadError(safeText(errorText(e)))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [clusterId, namespace, refresh, revision])

  const workloads = useMemo(() => [...new Set(pods.map((p) => p.workload))].sort(), [pods])
  const available = useMemo(() => {
    const terms = podQuery
      .trim()
      .toLowerCase()
      .split(/[\s,]+/)
      .filter(Boolean)
    return pods.filter(
      (p) => (!workload || p.workload === workload) && terms.every((t) => p.lookup.includes(t)),
    )
  }, [pods, workload, podQuery])
  const selected = chosen.map((id) => pods.find((p) => p.id === id)).filter((p): p is Pod => !!p)
  const options = [...new Set(selected.flatMap((p) => [...p.containers, ...p.other]))].sort()
  const activeContainer = options.includes(container) || container === '*' ? container : ''
  const sources = selected
    .flatMap((pod) => {
      const names =
        activeContainer === '*'
          ? pod.containers
          : activeContainer
            ? [...pod.containers, ...pod.other].filter((n) => n === activeContainer)
            : [pod.primary]
      return names.filter(Boolean).map((c) => ({ pod, container: c }))
    })
    .map((s, index) => ({ ...s, index }))
  const draft = { sources, tail, since, previous }
  const changed = !session || signature(session) !== signature(draft)
  const missing = session?.sources.some((s) => !pods.some((p) => p.id === s.pod.id))
  const ready = sources.length > 0 && sources.length <= cap && !loadError
  const live = session?.mode === 'follow'
  const select = (ids: string[]) => {
    setChosen(ids.slice(0, cap))
    setContainer('')
  }
  const start = () => {
    if (!ready) return
    setLines([])
    setErrors([])
    setChecked('')
    setCount(displayed)
    setSolo(null)
    setAtEnd(true)
    setBusy(true)
    setSession({ ...draft, mode: previous ? 'snapshot' : 'follow' })
  }
  const stop = () => {
    setSession(null)
    setLines([])
    setErrors([])
    setChecked('')
    setBusy(false)
    setSolo(null)
  }
  useEffect(() => {
    if (!session || session.mode === 'paused') {
      setBusy(false)
      return
    }
    let active = true
    let timeout: ReturnType<typeof setTimeout>
    const read = async () => {
      if (!active) return
      setBusy(true)
      const rows: Line[][] = [],
        failures: string[] = []
      await Promise.all(
        session.sources.map((source) =>
          schedule(async () => {
            if (!active) return
            try {
              const response = await call(clusterId, 'logs', {
                namespace: source.pod.namespace,
                name: source.pod.name,
                container: source.container,
                timestamps: true,
                previous: session.previous,
                tail: session.tail,
                since: session.since || undefined,
              })
              if (active) rows[source.index] = parseLines(String(response.text || ''), source, session.tail)
            } catch (e) {
              failures.push(sourceName(source) + ' · ' + safeText(errorText(e)))
            }
          }),
        ),
      )
      if (!active) return
      const merged = rows
        .flat()
        .sort((a, b) => a.stamp - b.stamp || a.fine.localeCompare(b.fine) || a.source.index - b.source.index)
      if (failures.length < session.sources.length) {
        setLines(merged)
        setChecked(new Date().toISOString().slice(11, 19))
      }
      setErrors(failures)
      setBusy(false)
      if (session.mode === 'follow') {
        const delay = failures.length === session.sources.length ? 12000 : 4000
        const poll = () => {
          if (active) document.hidden ? (timeout = setTimeout(poll, delay)) : void read()
        }
        timeout = setTimeout(poll, delay)
      }
    }
    void read()
    return () => {
      active = false
      clearTimeout(timeout)
    }
  }, [session, clusterId, schedule, refresh])

  const query = search.trim().toLowerCase()
  const matched = useMemo(
    () =>
      lines.filter(
        (line) =>
          (solo === null || line.source.index === solo) &&
          (!level || line.level === level) &&
          (!query ||
            [line.raw, line.time, sourceName(line.source)].some((value) =>
              value.toLowerCase().includes(query),
            )),
      ),
    [lines, solo, level, query],
  )
  const scrollEnd = () => {
    if (reader.current) reader.current.scrollTop = reader.current.scrollHeight
    setAtEnd(true)
  }
  useEffect(() => {
    setCount(displayed)
    setAtEnd(true)
  }, [query, level, solo])
  useEffect(() => {
    if (atEnd) scrollEnd()
  }, [matched, atEnd, wrap])
  const exportLines = async (download: boolean) => {
    const text = matched
      .map((row) => [row.time, '[' + sourceName(row.source) + ']', row.raw].filter(Boolean).join(' '))
      .join('\n')
    try {
      if (download) {
        const link = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' }))
        link.download = 'pod-logs-' + new Date().toISOString().slice(0, 19).replaceAll(':', '-') + '.txt'
        link.click()
        window.setTimeout(() => URL.revokeObjectURL(link.href), 1500)
      } else {
        await navigator.clipboard.writeText(text)
        notify('Copied ' + matched.length.toLocaleString() + ' matching lines')
      }
    } catch {
      notify(download ? 'Could not download logs.' : 'Clipboard access is unavailable.', true)
    }
  }
  const addable = available.filter((p) => !chosen.includes(p.id)).slice(0, cap - chosen.length)
  const state = !session
    ? 'Idle'
    : missing
      ? 'Source changed'
      : busy && !checked
        ? 'Reading'
        : errors.length === session.sources.length
          ? 'Unavailable'
          : session.previous
            ? 'Previous'
            : live
              ? 'Following'
              : 'Paused'

  return (
    <div className="lx-root">
      <aside className="lx-pods" aria-label="Log sources">
        <header className="lx-row">
          <Boxes />
          <strong>Pods</strong>
          <span className="lx-number">{available.length}</span>
          <button
            className="lx-icon lx-end"
            aria-label="Reload pods"
            title="Reload pods"
            disabled={loading}
            onClick={() => setRevision((n) => n + 1)}
          >
            <RefreshCw className={loading ? 'lx-spin' : ''} />
          </button>
        </header>
        <div className="lx-picker">
          <div className="lx-search">
            <Search />
            <input
              type="search"
              value={podQuery}
              aria-label="Filter by pod, namespace or label"
              placeholder="Pod, namespace or key=value"
              onChange={(e) => setPodQuery(e.target.value)}
            />
          </div>
          <select aria-label="Workload" value={workload} onChange={(e) => setWorkload(e.target.value)}>
            <option value="">All workloads</option>
            {workloads.map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
          </select>
          <div className="lx-row lx-pick-count">
            <span>
              {selected.length} of {cap} selected
            </span>
            <button
              className="lx-link lx-end"
              disabled={!addable.length}
              onClick={() => select([...chosen, ...addable.map((p) => p.id)])}
            >
              {chosen.length ? 'Add ' + addable.length : 'Select ' + addable.length}
            </button>
            <button className="lx-link" disabled={!chosen.length} onClick={() => select([])}>
              Clear
            </button>
          </div>
        </div>
        {truncated && (
          <div className="lx-notice">Showing {pods.length} pods. Select a namespace for a smaller list.</div>
        )}
        <div className="lx-options">
          {loadError ? (
            <div className="lx-notice" role="alert">
              {loadError}
              <button className="lx-link" onClick={() => setRevision((n) => n + 1)}>
                Retry
              </button>
            </div>
          ) : loading && !pods.length ? (
            <div className="lx-note" role="status">
              Loading pods…
            </div>
          ) : !available.length ? (
            <div className="lx-note">
              {pods.length ? 'No matching pods.' : 'No pods in this namespace.'}
              {pods.length > 0 && (
                <button
                  className="lx-link"
                  onClick={() => {
                    setWorkload('')
                    setPodQuery('')
                  }}
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            available.map((p) => {
              const checked = chosen.includes(p.id)
              return (
                <div className={'lx-pod' + (checked ? ' lx-picked' : '')} key={p.id}>
                  <label title={p.namespace + '/' + p.name}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!checked && chosen.length >= cap}
                      onChange={() =>
                        select(checked ? chosen.filter((id) => id !== p.id) : [...chosen, p.id])
                      }
                    />
                    <span>
                      <b>{p.name}</b>
                      <small>
                        <i className={p.status === 'Running' ? 'lx-ok' : 'lx-wait'} />
                        {p.status} · {p.namespace}
                      </small>
                    </span>
                  </label>
                  <button
                    className="lx-icon"
                    title="Inspect pod"
                    aria-label={'Inspect ' + p.name}
                    onClick={() => onNavigate('pods', p.namespace + '/' + p.name)}
                  >
                    <ArrowUpRight />
                  </button>
                </div>
              )
            })
          )}
        </div>
      </aside>
      <section className="lx-main" aria-label="Combined logs">
        <div className="lx-controls">
          <label className="lx-container">
            Container
            <select value={activeContainer} onChange={(e) => setContainer(e.target.value)}>
              <option value="">Default per pod</option>
              <option value="*">All app containers</option>
              {options.map((option) => {
                const n = selected.filter((p) => [...p.containers, ...p.other].includes(option)).length
                return (
                  <option key={option} value={option}>
                    {option}
                    {n !== selected.length ? ' (' + n + ' pods)' : ''}
                  </option>
                )
              })}
            </select>
          </label>
          <label>
            Time range
            <select value={since} onChange={(e) => setSince(e.target.value)}>
              <option value="5m">Last 5 min</option>
              <option value="15m">Last 15 min</option>
              <option value="1h">Last hour</option>
              <option value="6h">Last 6 hours</option>
              <option value="24h">Last 24 hours</option>
              <option value="">All available</option>
            </select>
          </label>
          <label>
            Tail per stream
            <select value={tail} onChange={(e) => setTail(Number(e.target.value))}>
              {[50, 100, 250, 500, 1000].map((n) => (
                <option key={n} value={n}>
                  {n} lines
                </option>
              ))}
            </select>
          </label>
          <label className="lx-previous" title="Read the previous instance of each selected container">
            <input type="checkbox" checked={previous} onChange={(e) => setPrevious(e.target.checked)} />
            Previous
          </label>
          <button className="lx-start" disabled={!ready || !changed} onClick={start}>
            {session && !changed ? <Check /> : <Play />}
            {session ? (changed ? 'Apply' : 'Applied') : 'Start logs'}
          </button>
        </div>
        {sources.length > cap ? (
          <div className="lx-notice">
            Choose fewer containers. You can read up to {cap} streams at a time.
          </div>
        ) : missing ? (
          <div className="lx-notice">
            A selected pod left the list. Choose current pods and apply to resume.
          </div>
        ) : (
          session &&
          changed && (
            <div className="lx-pending">
              Showing the last applied selection.{' '}
              {ready ? 'Apply to switch sources.' : 'Select pods or stop the current session.'}
            </div>
          )
        )}
        <div className="lx-row lx-filters">
          <div className="lx-search">
            <Search />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search logs"
              placeholder="Search messages or sources"
            />
          </div>
          <select aria-label="Log level" value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="">All levels</option>
            {Object.entries(levels).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
          <button
            className="lx-icon"
            aria-label="Wrap lines"
            title="Wrap lines"
            aria-pressed={wrap}
            onClick={() => setWrap(!wrap)}
          >
            <WrapText />
          </button>
          <button
            className="lx-icon"
            aria-label="Copy matching lines"
            title="Copy matching lines"
            disabled={!matched.length}
            onClick={() => exportLines(false)}
          >
            <Copy />
          </button>
          <button
            className="lx-icon"
            aria-label="Download matching lines"
            title="Download matching lines"
            disabled={!matched.length}
            onClick={() => exportLines(true)}
          >
            <Download />
          </button>
        </div>
        <div className="lx-terminal">
          <div className="lx-row lx-top">
            <span className="lx-status">
              {busy ? (
                <LoaderCircle className="lx-spin" />
              ) : (
                <i className={live && !errors.length ? 'lx-ok' : ''} />
              )}
              {state}
            </span>
            {session && (
              <span className="lx-summary">
                {session.sources.length} {session.sources.length === 1 ? 'stream' : 'streams'} ·{' '}
                {matched.length.toLocaleString()} lines
              </span>
            )}
            <span className="lx-end" />
            {session && (
              <>
                {!session.previous && (
                  <button
                    disabled={missing}
                    onClick={() => setSession({ ...session, mode: live ? 'paused' : 'follow' })}
                  >
                    {live ? <Pause /> : <Play />}
                    {live ? 'Pause' : 'Follow'}
                  </button>
                )}
                <button
                  className="lx-icon"
                  disabled={busy || missing}
                  aria-label="Refresh logs"
                  title="Refresh logs"
                  onClick={() => setSession({ ...session, mode: live ? 'follow' : 'snapshot' })}
                >
                  <RefreshCw />
                </button>
                <button
                  className="lx-icon"
                  title="Stop and clear logs"
                  aria-label="Stop and clear logs"
                  onClick={stop}
                >
                  <Square />
                </button>
              </>
            )}
          </div>
          {session && (
            <div className="lx-row lx-sources">
              {session.sources.map((s) => (
                <button
                  key={s.index}
                  aria-pressed={solo === s.index}
                  title={sourceName(s) + (solo === s.index ? ' · Show all' : ' · Show only this source')}
                  onClick={() => setSolo(solo === s.index ? null : s.index)}
                >
                  <b style={{ color: colors[s.index] }}>{s.index + 1}</b>
                  <span>
                    {s.pod.name}
                    {s.container !== s.pod.primary ? '/' + s.container : ''}
                  </span>
                  {solo === s.index && <X />}
                </button>
              ))}
            </div>
          )}
          {errors.length > 0 && (
            <div className="lx-fail" role="alert">
              {errors.map((error, i) => (
                <div key={i}>
                  <AlertCircle />
                  {error}
                </div>
              ))}
              {lines.length > 0 && errors.length === session?.sources.length && (
                <p>Showing the last successful read.</p>
              )}
            </div>
          )}
          <div className="lx-screen">
            <div
              ref={reader}
              role="region"
              aria-label="Log output"
              tabIndex={0}
              className={'lx-output' + (wrap ? ' lx-wrap' : '')}
              onScroll={(e) => {
                const el = e.currentTarget
                setAtEnd(el.scrollHeight - el.scrollTop - el.clientHeight < 28)
              }}
            >
              {matched.length > count && (
                <button className="lx-earlier" onClick={() => setCount((n) => n + displayed)}>
                  Show earlier lines
                </button>
              )}
              {matched.length ? (
                matched.slice(-count).map((row, i) => (
                  <div key={i} className="lx-line">
                    <time title={row.time || 'No timestamp'}>
                      {row.time ? new Date(row.stamp).toISOString().slice(11, 23) : '—'}
                    </time>
                    <b title={sourceName(row.source)} style={{ color: colors[row.source.index] }}>
                      {row.source.index + 1}
                    </b>
                    <span className={'lx-level lx-' + row.level}>
                      {row.level === 'other' ? '·' : row.level.toUpperCase()}
                    </span>
                    <span className="lx-message">
                      <Highlight value={row.message} query={query} />
                    </span>
                  </div>
                ))
              ) : (
                <div className="lx-empty">
                  {!session ? (
                    <>
                      <Terminal />
                      <strong>Combine logs from multiple pods</strong>
                      <span>Select up to {cap} pods and choose Start logs.</span>
                    </>
                  ) : busy ? (
                    <>
                      <LoaderCircle className="lx-spin" />
                      Reading logs…
                    </>
                  ) : lines.length ? (
                    <>
                      <ListFilter />
                      <strong>No matching lines</strong>
                      <button
                        onClick={() => {
                          setSearch('')
                          setLevel('')
                          setSolo(null)
                        }}
                      >
                        Reset filters
                      </button>
                    </>
                  ) : (
                    <>
                      <Terminal />
                      <strong>{errors.length ? 'No logs available' : 'No lines in this time range'}</strong>
                      <span>
                        {errors.length
                          ? 'Check the source errors above.'
                          : 'Try a longer time range or a different container.'}
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>
            {!atEnd && matched.length > 0 && (
              <button className="lx-bottom" onClick={scrollEnd}>
                <ArrowDownToLine />
                Jump to latest
              </button>
            )}
          </div>
          <footer className="lx-row">
            <span>{checked ? 'Last read ' + checked + ' UTC' : 'Times in UTC'}</span>
            <span className="lx-end">
              {matched.length > count
                ? 'Showing latest ' + count + ' matches'
                : live
                  ? 'Refreshes every ' + (errors.length === session?.sources.length ? 12 : 4) + 's'
                  : 'Read only'}
            </span>
          </footer>
        </div>
      </section>
    </div>
  )
}
