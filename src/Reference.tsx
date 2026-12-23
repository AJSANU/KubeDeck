import { useState, useEffect, useRef } from 'react'
import {
  Check,
  ChevronRight,
  Clipboard,
  CornerDownLeft,
  Play,
  Search,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react'
import { call, errorText, type Cluster, getName } from './api'
type Props = {
  cluster?: Cluster
  namespace: string
  page: string
  close: () => void
  notify: (s: string, err?: boolean) => void
  startConsole: boolean
}
function format(d: any) {
  if (typeof d?.text === 'string') return d.text
  if (d?.items) {
    if (!d.items.length) return 'No matching resources.'
    const a = d.items
      .slice(0, 500)
      .map((x: any) => [
        x.metadata?.namespace || '—',
        x.metadata?.name || x.name,
        x.status?.phase || x.type || x.usage?.cpu || x.kind || '—',
        x.usage?.memory || x.status?.readyReplicas?.toString() || '',
      ])
    return (
      [['NAMESPACE', 'NAME', 'STATUS / CPU', 'MEM / READY'], ...a]
        .map((r: any[]) => r.map((v, i) => String(v ?? '').padEnd([24, 46, 17, 6][i])).join(' '))
        .join('\n') +
      (d.truncated || d.items.length > 500 ? '\nPartial result. Narrow the selection for more detail.' : '')
    )
  }
  return JSON.stringify(d, null, 2)
}
export default function Reference({ cluster, namespace, page, close, notify, startConsole }: Props) {
  const [query, setQuery] = useState(''),
    [copied, setCopied] = useState(''),
    [obj, setObj] = useState(''),
    [tab, setTab] = useState(startConsole ? 'console' : 'guide'),
    [input, setInput] = useState(''),
    [loading, setLoading] = useState(false)
  const [out, setOut] = useState<{ cmd: string; text: string; error?: boolean }[]>([]),
    [idx, setIdx] = useState(0)
  const bottom = useRef<HTMLDivElement>(null)
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' })
  }, [out, loading, tab])
  const ns = namespace ? ' -n ' + namespace : ' -A',
    one = ' -n ' + (namespace || 'default'),
    arg = obj.trim() || '<name>'
  const groups: [string, [string, string][]][] = [
    [
      'Explore',
      [
        ['List pods', 'get pods' + ns],
        ['Workload replicas', 'get deployments' + ns],
        ['Node inventory', 'get nodes'],
        ['Namespaces', 'get namespaces'],
        ['Recent events', 'get events' + ns],
        ['List services', 'get services' + ns],
      ],
    ],
    [
      'Troubleshoot',
      [
        ['Describe a pod', 'describe pod ' + arg + one],
        ['Latest logs', 'logs ' + arg + one + ' --tail=100'],
        ['Previous container', 'logs ' + arg + one + ' --previous'],
        ['Logs with timestamps', 'logs ' + arg + one + ' --since=15m --timestamps'],
        ['Pending pods', 'get pods' + ns + ' --field-selector=status.phase=Pending'],
        ['Pod manifest', 'get pod ' + arg + one + ' -o yaml'],
      ],
    ],
    [
      'Resources',
      [
        ['Node usage', 'top nodes'],
        ['Pod usage', 'top pods' + ns],
        ['Autoscalers', 'get hpa' + ns],
        ['Disruption budgets', 'get pdb' + ns],
        ['Persistent volumes', 'get pv'],
        ['Storage claims', 'get pvc' + ns],
      ],
    ],
    [
      'Access & releases',
      [
        ['Rollout history', 'rollout history deployment/' + arg + one],
        ['Read permissions', 'auth can-i list pods' + one],
        ['Effective roles', 'auth can-i --list' + one],
        ['Ingress routes', 'get ingress' + ns],
        ['Daemon sets', 'get daemonsets' + ns],
      ],
    ],
  ]
  if (
    [
      'pods',
      'nodes',
      'deployments',
      'services',
      'events',
      'statefulsets',
      'daemonsets',
      'ingresses',
      'namespaces',
      'configmaps',
      'cronjobs',
      'jobs',
    ].includes(page)
  )
    groups.unshift([
      'This view',
      [['List ' + page, 'get ' + page + (['nodes', 'namespaces'].includes(page) ? '' : ns)]],
    ])
  async function run(cmd: string) {
    if (!cluster) {
      notify('Open a cluster to run a command.', true)
      return
    }
    if (!cmd.trim() || loading) return
    if (cmd.includes('<name>')) {
      notify('Enter a resource name first.', true)
      return
    }
    setTab('console')
    setLoading(true)
    setInput('')
    setIdx(0)
    try {
      const v = await call(cluster.id, 'console', { input: cmd, namespace })
      setOut((o) => [...o.slice(-25), { cmd, text: format(v) }])
    } catch (e) {
      setOut((o) => [...o.slice(-25), { cmd, text: errorText(e), error: true }])
    } finally {
      setLoading(false)
    }
  }
  const filtered = groups
    .map(([g, lines]) => ({
      g,
      lines: lines.filter((r) => (g + ' ' + r.join(' ')).toLowerCase().includes(query.toLowerCase())),
    }))
    .filter((i) => i.lines.length)
  return (
    <aside
      aria-label="kubectl reference"
      className={'reference ' + (tab === 'console' ? 'console-mode' : '')}
    >
      <div className="ref-title">
        <SquareTerminal size={17} />
        <b>kubectl</b>
        <button aria-label="Close reference" onClick={close}>
          <X size={18} />
        </button>
      </div>
      <div className="ref-tabs">
        <button className={tab === 'guide' ? 'selected' : ''} onClick={() => setTab('guide')}>
          Reference
        </button>
        <button className={tab === 'console' ? 'selected' : ''} onClick={() => setTab('console')}>
          Console
        </button>
      </div>
      {tab === 'guide' ? (
        <>
          <div className="ref-form">
            <label className="searchbox">
              <Search />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a command…" />
            </label>
            <input
              aria-label="Resource name"
              placeholder="Resource name for <name>"
              className="kd-input"
              value={obj}
              onChange={(e) => setObj(e.target.value.replace(/[^-a-z0-9.]/g, ''))}
            />
            <small>
              {cluster
                ? 'Run here uses the selected context. Copied commands use your terminal’s context.'
                : 'Open a cluster to run. Copied commands use your terminal’s context.'}
            </small>
          </div>
          <div className="ref-list">
            {!filtered.length && <p className="hint">No matching commands.</p>}
            {filtered.map(({ g, lines }) => (
              <div key={g}>
                <h3>{g}</h3>
                {lines.map(([label, cmd]) => (
                  <div className="cmd" key={label}>
                    <div>
                      <span>{label}</span>
                      <button
                        title="Copy command"
                        aria-label={'Copy ' + label}
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText('kubectl ' + cmd)
                            setCopied(label)
                            setTimeout(() => setCopied(''), 1500)
                          } catch {
                            notify('Allow clipboard access to copy commands.', true)
                          }
                        }}
                      >
                        {copied === label ? <Check size={14} /> : <Clipboard size={14} />}
                      </button>
                      <button
                        title={cluster ? 'Run here' : 'Select a cluster first'}
                        disabled={!cluster || loading || cmd.includes('<name>')}
                        aria-label={'Run ' + label}
                        onClick={() => run('kubectl ' + cmd)}
                      >
                        <Play size={13} />
                      </button>
                    </div>
                    <code>kubectl {cmd}</code>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="console-head">
            <span>{cluster ? getName(cluster) : 'No active cluster'}</span>
            <button title="Clear console" onClick={() => setOut([])}>
              <Trash2 size={14} />
            </button>
          </div>
          <div className="terminal">
            <div className="welcome">
              Read-only kubectl console
              <br />
              get · describe · logs · top · auth can-i · rollout history
            </div>
            {out.map((x, i) => (
              <div key={i}>
                <div className="typed">$ {x.cmd}</div>
                <pre className={x.error ? 'err' : ''}>{x.text}</pre>
              </div>
            ))}
            {loading && <div>Reading cluster…</div>}
            <div ref={bottom} />
          </div>
          <form
            className="terminal-input"
            onSubmit={(e) => {
              e.preventDefault()
              run(input)
            }}
          >
            <ChevronRight size={16} />
            <input
              aria-label="kubectl command"
              value={input}
              disabled={loading || !cluster}
              autoFocus
              onChange={(e) => setInput(e.target.value)}
              placeholder={cluster ? 'kubectl get pods' : 'Select a cluster first'}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                  e.preventDefault()
                  let i = Math.max(0, Math.min(out.length, idx + (e.key === 'ArrowUp' ? 1 : -1)))
                  setIdx(i)
                  setInput(out[out.length - i]?.cmd || '')
                }
              }}
            />
            <button disabled={loading || !cluster || !input} title="Run command">
              <CornerDownLeft size={15} />
            </button>
          </form>
        </>
      )}
    </aside>
  )
}
