import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertCircle, Box, Clipboard, ExternalLink, Loader2, RefreshCw, Search, Terminal } from 'lucide-react'
import { call, errorText } from './api'
import { inEditor } from './editor'
import { configPicker } from './desktop'
import './node-panel.css'

type Obj = Record<string, any>
type Props = {
  tab: 'Node logs' | 'Connect' | 'Pods'
  clusterId: string
  clusterLabel: string
  node: Obj
  namespace: string
  allowWrites: boolean
  refresh: number
  onPod: (key: string) => void
  showScheduled: () => void
  renderLogs: (pod: Obj, back: () => void) => ReactNode
  notify: (message: string, error?: boolean) => void
}

function useRead<T>(props: Props, action: string, params: Obj) {
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ params: Obj; data?: T; error?: string }>()
  useEffect(() => {
    let current = true
    setResult(undefined)
    call(props.clusterId, action, params).then(
      (data) => {
        if (current) setResult({ params, data })
      },
      (err) => {
        if (current) setResult({ params, error: errorText(err) })
      },
    )
    return () => {
      current = false
    }
  }, [props.clusterId, props.refresh, action, params, revision])
  const active = result?.params === params ? result : undefined
  return { ...active, busy: !active, retry: () => setRevision((v) => v + 1) }
}

function ReadStatus({ busy, error, hint }: { busy: boolean; error?: string; hint: string }) {
  if (busy)
    return (
      <div className="rb-inline rb-hint" role="status">
        <Loader2 size={15} className="rb-spin" />
        Loading…
      </div>
    )
  if (!error) return null
  return (
    <div className="np-error" role="alert">
      <div className="rb-notice">
        <AlertCircle size={15} />
        {error}
      </div>
      <p className="rb-hint">{hint}</p>
    </div>
  )
}

function Copy({ label, text, notify }: { label: string; text: string; notify: Props['notify'] }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      notify('Copied to clipboard')
    } catch {
      notify('Clipboard access failed. Select the text and copy it manually.', true)
    }
  }
  return (
    <button aria-label={label} title={label} disabled={!text} onClick={copy}>
      <Clipboard size={14} />
      Copy
    </button>
  )
}

function NodeLogs(props: Props) {
  const [service, setService] = useState('kubelet')
  const [tail, setTail] = useState(250)
  const [filter, setFilter] = useState('')
  const name = props.node.metadata.name
  const params = useMemo(() => ({ resource: 'nodes', name, service, tail }), [name, service, tail])
  const read = useRead<{ text: string }>(props, 'nodeLogs', params)
  const raw = read.data?.text ?? ''
  const lines = useMemo(() => (raw ? raw.replace(/\r?\n$/, '').split(/\r?\n/) : []), [raw])
  const term = filter.trim().toLowerCase()
  const matches = term ? lines.filter((line) => line.toLowerCase().includes(term)) : lines
  const text = matches.join('\n')
  return (
    <section className="rb-pane rb-fill np-logs">
      <div className="rb-inline">
        <select
          className="rb-grow"
          aria-label="Node log service"
          value={service}
          onChange={(e) => setService(e.target.value)}
        >
          {['kubelet', 'containerd', 'kube-proxy', 'crio'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select aria-label="Node log lines" value={tail} onChange={(e) => setTail(Number(e.target.value))}>
          {[100, 250, 500, 1000].map((n) => (
            <option key={n} value={n}>
              {n} lines
            </option>
          ))}
        </select>
        <button
          aria-label="Refresh node logs"
          title="Refresh node logs"
          disabled={read.busy}
          onClick={read.retry}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      <div className="rb-inline">
        <label className="rb-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="Filter node logs"
            placeholder="Filter log lines"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
        <Copy label="Copy node logs" text={text} notify={props.notify} />
      </div>
      <div className="rb-inline">
        <small>{props.clusterId === 'demo' ? 'Sample logs' : 'Node-wide logs'} · All namespaces</small>
        {read.data && (
          <small className="rb-count" role="status">
            {term ? matches.length + ' of ' : ''}
            {lines.length} lines
          </small>
        )}
      </div>
      <ReadStatus
        {...read}
        hint="Reading service logs requires node log access and a kubelet that supports log queries. Check whether this service runs on the node. For container logs, open a pod from the Pods tab."
      />
      {read.error && (
        <div className="rb-inline">
          <button onClick={props.showScheduled}>
            <Box size={15} /> View scheduled pods and logs
          </button>
        </div>
      )}
      {read.data && (
        <pre className="rb-output rb-terminal" tabIndex={0} aria-label="Node log output">
          {text || (lines.length ? 'No matching log lines.' : 'No log lines returned for this service.')}
        </pre>
      )}
    </section>
  )
}

function podSummary(pod: Obj) {
  const { metadata, status, spec } = pod
  const containers: Obj[] = status?.containerStatuses || []
  const all: Obj[] = [...(status?.initContainerStatuses || []), ...containers]
  const ready = containers.filter((c) => c.ready).length
  const total = spec.containers?.length || containers.length
  const restarts = all.reduce((sum, c) => sum + (c.restartCount || 0), 0)
  const waiting = all.find((c) => c.state?.waiting?.reason)?.state.waiting.reason
  const phase = metadata.deletionTimestamp ? 'Terminating' : waiting || status?.phase || 'Unknown'
  const healthy = phase === 'Succeeded' || (phase === 'Running' && ready === total && total > 0)
  const tone = healthy ? 'good' : /Failed|Error|BackOff|Invalid|^Err/.test(phase) ? 'bad' : 'warn'
  const key = metadata.namespace + '/' + metadata.name
  return { key, pod, name: metadata.name, ns: metadata.namespace, phase, tone, ready, total, restarts }
}

function NodePods(props: Props) {
  const [logPod, setLogPod] = useState<Obj>()
  const [filter, setFilter] = useState('')
  const name = props.node.metadata.name
  const namespace = props.namespace
  const params = useMemo(
    () => ({
      resource: 'pods',
      namespace: namespace || undefined,
      fieldSelector: 'spec.nodeName=' + name,
      limit: 2000,
    }),
    [name, namespace],
  )
  const read = useRead<{ items: Obj[]; truncated?: boolean; continue?: string }>(props, 'list', params)
  const pods = useMemo(
    () =>
      (read.data?.items || [])
        .filter(
          (p) =>
            p.spec?.nodeName === name &&
            p.metadata?.name &&
            p.metadata.namespace &&
            (!namespace || p.metadata.namespace === namespace),
        )
        .map(podSummary)
        .sort((a, b) => a.key.localeCompare(b.key)),
    [read.data, name, namespace],
  )
  const term = filter.trim().toLowerCase()
  const matches = pods.filter((p) => (p.key + ' ' + p.phase).toLowerCase().includes(term))
  if (logPod) return props.renderLogs(logPod, () => setLogPod(undefined))
  return (
    <section className="rb-pane np-pods">
      <div className="rb-inline">
        <h3>
          <Box size={15} />
          Scheduled pods
        </h3>
        <small className="rb-count">{namespace || 'All namespaces'}</small>
      </div>
      <div className="rb-inline">
        <label className="rb-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="Search scheduled pods"
            placeholder="Search pods, namespaces or status"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
        <button
          title="Refresh scheduled pods"
          aria-label="Refresh scheduled pods"
          disabled={read.busy}
          onClick={read.retry}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      <ReadStatus
        {...read}
        hint="Check whether you can list pods in the selected namespace. If cluster-wide access is restricted, choose a namespace in the toolbar."
      />
      {read.data && (
        <>
          <small role="status">
            {matches.length} of {pods.length} pods
            {(read.data.truncated || read.data.continue) && ' · Partial list. Choose a narrower namespace.'}
          </small>
          {matches.length ? (
            <ul className="np-list">
              {matches.map((p) => (
                <li key={p.key}>
                  <div className="np-pod-main">
                    <button className="rb-link" onClick={() => props.onPod(p.key)}>
                      {p.name}
                    </button>
                    <small>{p.ns}</small>
                  </div>
                  <div className="np-pod-state">
                    <span className={'rb-badge rb-' + p.tone}>
                      <i />
                      {p.phase}
                    </span>
                    <small>
                      {p.ready}/{p.total} ready · {p.restarts} {p.restarts === 1 ? 'restart' : 'restarts'}
                    </small>
                  </div>
                  <button
                    aria-label={'Logs for ' + p.key}
                    title="Container logs"
                    onClick={() => setLogPod(p.pod)}
                  >
                    Logs
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="rb-empty">
              <Box size={22} />
              {term ? 'No matching pods.' : 'No pods scheduled here in this namespace scope.'}
            </div>
          )}
        </>
      )}
    </section>
  )
}

function Launch({ props, alias }: { props: Props; alias: string }) {
  const { name, uid } = props.node.metadata
  const [confirm, setConfirm] = useState('')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const canLaunch = Boolean(
    name && uid && props.clusterId !== 'demo' && props.allowWrites && confirm === name && !working,
  )
  async function launch() {
    if (!canLaunch) return
    setWorking(true)
    setError('')
    setConfirm('')
    try {
      const result = await call(props.clusterId, 'nodeConnect', {
        resource: 'nodes',
        name,
        uid,
        confirm,
        expectedAlias: alias,
      })
      props.notify(result.text || 'Terminal opened for ' + alias)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setWorking(false)
    }
  }
  return (
    <div className="np-confirm">
      <p>
        {inEditor
          ? 'Opens an SSH session in the integrated terminal. Authenticate only in that terminal.'
          : 'Opens an interactive SSH session in Terminal outside KubeDeck. Authenticate only in Terminal.'}
      </p>
      <label>
        Type <b>{name}</b> to confirm
        <input
          aria-label="Confirm node name"
          autoComplete="off"
          spellCheck={false}
          disabled={working}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
      </label>
      {error && (
        <div className="rb-notice" role="alert">
          <AlertCircle size={14} />
          {error}
        </div>
      )}
      <button className="rb-primary" disabled={!canLaunch} onClick={launch}>
        {working ? <Loader2 size={14} className="rb-spin" /> : <ExternalLink size={14} />} Open Terminal
      </button>
    </div>
  )
}

function NodeAccess(props: Props) {
  const name = props.node.metadata.name
  const params = useMemo(() => ({ resource: 'nodes', name }), [name])
  const read = useRead<{ alias?: string; canOpen: boolean }>(props, 'nodeAccess', params)
  const demo = props.clusterId === 'demo'
  const alias = !demo && read.data?.alias
  const mapping = JSON.stringify({ [props.clusterId]: { [name]: 'my-node-alias' } }, null, 2)
  const command = alias && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(alias) ? 'ssh ' + alias : ''
  return (
    <section className="rb-pane np-access">
      <div className="rb-inline">
        <h3>
          <Terminal size={16} />
          SSH access
        </h3>
        <span className="rb-push" />
        <button aria-label="Retry SSH lookup" disabled={read.busy} onClick={read.retry}>
          <RefreshCw size={14} />
          Retry
        </button>
      </div>
      <div className="np-target">
        <span>Context</span>
        <strong>{props.clusterLabel}</strong>
        <span>Node</span>
        <strong>{name}</strong>
      </div>
      <ReadStatus
        {...read}
        hint="Check your local mapping and retry. Use an SSH alias configured on this machine."
      />
      {demo && (
        <p className="rb-hint">SSH is unavailable in the offline sample. Open a live context to connect.</p>
      )}
      {!read.busy &&
        (command && alias ? (
          <>
            <div className="np-command">
              <code>{command}</code>
              <Copy label="Copy SSH command" text={command} notify={props.notify} />
            </div>
            {props.allowWrites && read.data?.canOpen && props.node.metadata.uid ? (
              <Launch key={alias} props={props} alias={alias} />
            ) : (
              <p className="rb-hint">
                {!props.allowWrites
                  ? inEditor
                    ? 'Use KubeDeck: Change Session Access to allow supported Terminal launches, or copy the command.'
                    : configPicker
                      ? 'To allow Terminal launch, choose Session → Enable Writes… → Restart With Writes in the macOS menu bar. You can also copy the command and run it yourself.'
                      : 'This session is read-only. Run the copied command in Terminal or restart KubeDeck with ./kubedeck connect --write to enable launching.'
                  : 'Terminal launch is unavailable for this node. Run the copied command in your own terminal.'}
              </p>
            )}
          </>
        ) : (
          <>
            {!demo && !read.error && (
              <p>{alias ? 'The mapped SSH alias is invalid.' : 'No SSH alias is mapped to this node.'}</p>
            )}
            <div className="np-setup">
              <div className="rb-inline">
                <h3>{demo ? 'Example SSH mapping' : 'Set up SSH access'}</h3>
                <span className="rb-push" />
                <Copy label="Copy SSH mapping" text={mapping} notify={props.notify} />
              </div>
              <p>
                Merge this entry into <code>~/.kubedeck/nodes.json</code> or the local file named by{' '}
                <code>KUBEDECK_NODE_SSH</code>.
              </p>
              <pre className="rb-snippet" tabIndex={0}>
                {mapping}
              </pre>
              <p className="rb-hint">
                Replace <code>my-node-alias</code> with a trusted host alias from <code>~/.ssh/config</code>,
                save the file and choose Retry. Keep credentials and private keys out of the mapping.
              </p>
            </div>
          </>
        ))}
    </section>
  )
}

export default function NodePanel(props: Props) {
  const Panel = props.tab === 'Pods' ? NodePods : props.tab === 'Node logs' ? NodeLogs : NodeAccess
  return (
    <Panel
      key={[props.clusterId, props.node.metadata.name, props.node.metadata.uid, props.namespace].join('/')}
      {...props}
    />
  )
}
