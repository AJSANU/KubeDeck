import EditorWelcome from './EditorWelcome'
import { useState, useMemo } from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  ChevronsUpDown,
  Clipboard,
  Database,
  FolderOpen,
  Layers,
  LockKeyhole,
  Network,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react'
import {
  call,
  displayRegion,
  getName,
  save,
  stored,
  type Catalog,
  type Cluster,
  type Status,
  errorText,
} from './api'
export function providerGlyph(provider: string) {
  const managed = import.meta.env.MODE !== 'vscode' && provider === 'OMK'
  return (
    <span className={'glyph ' + (managed ? 'managed' : provider)}>
      {managed ? <Layers size={17} /> : <Network size={17} />}
    </span>
  )
}
export const human = (v: string) =>
  v === 'prod'
    ? 'Production'
    : v === 'ppe'
      ? 'PPE'
      : v === 'dev'
        ? 'Dev'
        : v
          ? v[0].toUpperCase() + v.slice(1)
          : 'Other'
export function Pill({ state }: { state?: Status }) {
  let name = state?.status || 'idle'
  return (
    <span title={state?.error} className={'state ' + name}>
      <i />
      {
        (
          {
            idle: 'Not checked',
            connected: 'Connected',
            connecting: 'Checking',
            failed: 'Unavailable',
          } as Record<string, string>
        )[name]
      }
    </span>
  )
}
function Skyline({ place }: { place: string }) {
  const id = 'land' + place.replace(/[^a-z0-9]/gi, '')
  const phx = import.meta.env.MODE !== 'vscode' && place === 'Phoenix',
    sea = import.meta.env.MODE !== 'vscode' && place === 'Mumbai'
  return (
    <svg className="skyline" viewBox="0 0 276 116" preserveAspectRatio="xMaxYMax meet" aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".05" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".32" />
        </linearGradient>
      </defs>
      <circle cx={phx ? 212 : 207} cy={phx ? 46 : 47} r={phx ? 24 : 20} fill="currentColor" opacity=".17" />
      <path
        d="M90 84 151 44 162 47 183 34 232 59 259 36 285 50V116H100Z"
        fill={'url(#' + id + ')'}
        opacity=".43"
      />
      {phx ? (
        <>
          <path
            d="M77 104 135 83 160 75 172 70 180 50 187 50 189 33 195 33 198 52 203 54 207 71 229 78 238 71 243 45 250 47 255 41 263 42 267 63 276 59V116H77"
            fill="currentColor"
            opacity=".16"
          />
          <path d="M12 116 Q95 103 144 95T244 85L276 73V116Z" fill="currentColor" opacity=".21" />
          <path
            d="M222 105V62m0 25q-10 0-10-8v-9m10 9q10 0 10-9v-6M163 104V82m0 12q-6 0-6-5v-4"
            stroke="currentColor"
            strokeWidth="4.5"
            fill="none"
            strokeLinecap="round"
            opacity=".65"
          />
          <path d="M118 116L189 105 219 99 242 101 276 91V116Z" fill="currentColor" opacity=".5" />
        </>
      ) : sea ? (
        <>
          <path d="M0 106Q140 99 276 95V116H0Z" fill="currentColor" opacity=".18" />
          <g stroke="currentColor" fill="none" opacity=".76">
            <path d="M88 94 276 75M153 105V55M159 104V54M231 99V26M238 98V25" strokeWidth="3" />
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <path
                key={i}
                d={
                  'M' +
                  (107 + i * 7) +
                  ' 92 153 56 ' +
                  (199 - i * 7) +
                  ' 84M' +
                  (180 + i * 8) +
                  ' 84 231 27 ' +
                  (282 - i * 7) +
                  ' 75'
                }
              />
            ))}
          </g>
          <path d="M124 113H202M212 108H271M238 114H257" stroke="currentColor" opacity=".5" />
        </>
      ) : (
        <>
          <path d="M25 110Q106 99 163 63T276 62V116Z" fill="currentColor" opacity=".15" />
          <path d="M40 116Q104 86 165 89T276 58V116Z" fill="currentColor" opacity=".22" />
          <path d="M125 116 208 96 244 89 276 79V116Z" fill="currentColor" opacity=".33" />
          {Array.from({ length: 13 }, (_, i) => (
            <path
              key={i}
              d="M0 0 -4 9 -2 9 -7 17 -4 17 -10 27 10 27 4 17 7 17 2 9 4 9Z"
              transform={
                'translate(' +
                (151 + i * 10) +
                ' ' +
                (97 - i * 3 - (i % 3) * 6) +
                ') scale(' +
                (0.48 + i * 0.044) +
                ')'
              }
              fill="currentColor"
              opacity={0.32 + i * 0.027}
            />
          ))}
        </>
      )}
      <path
        d="M143 33q4-4 8 0 4-5 8-3m10-11q4-3 6 0 3-3 6-2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.3"
        opacity=".53"
      />
    </svg>
  )
}
type Props = {
  catalog: Catalog
  open: (c: Cluster) => void
  update: (c: Catalog) => void
  reload: () => void
  notify: (s: string, e?: boolean) => void
  add: () => void
  sample: () => void
}
export default function Fleet({ catalog, open, update, reload, notify, add, sample }: Props) {
  const [query, setQuery] = useState(''),
    [region, setRegion] = useState(''),
    [provider, setProvider] = useState(''),
    [env, setEnv] = useState(''),
    [status, setStatus] = useState(''),
    [namespace, setNamespace] = useState(''),
    [star, setStar] = useState(false)
  const [pins, setPins] = useState<string[]>(() => stored('pins', [])),
    [inspect, setInspect] = useState<Cluster>(),
    [desc, setDesc] = useState(false)
  const { clusters, states } = catalog
  const regions = useMemo(
    () =>
      Array.from(new Set(clusters.map((c) => displayRegion(c.region)))).sort(
        (a, b) =>
          clusters.filter((c) => displayRegion(c.region) === b).length -
          clusters.filter((c) => displayRegion(c.region) === a).length,
      ),
    [clusters],
  )
  const connected = clusters.filter((c) => states[c.id]?.status === 'connected').length
  const rows = clusters
    .filter(
      (c) =>
        [
          c.name,
          c.context,
          c.source,
          c.region,
          c.environment,
          displayRegion(c.region),
          c.provider,
          c.namespace,
        ]
          .join(' ')
          .toLowerCase()
          .includes(query.trim().toLowerCase()) &&
        (!region || displayRegion(c.region) === region) &&
        (!env || c.environment === env) &&
        (!namespace || c.namespace === namespace) &&
        (!provider || c.provider === provider) &&
        (!status || (states[c.id]?.status || 'idle') === status) &&
        (!star || pins.includes(c.id)),
    )
    .sort(
      (a, b) =>
        Number(pins.includes(b.id)) - Number(pins.includes(a.id)) ||
        Number(states[b.id]?.status === 'connected') - Number(states[a.id]?.status === 'connected') ||
        (desc ? -1 : 1) * getName(a).localeCompare(getName(b)),
    )
  const reset = () => {
    setQuery('')
    setRegion('')
    setEnv('')
    setNamespace('')
    setProvider('')
    setStatus('')
    setStar(false)
  }
  async function probe() {
    try {
      update(await call('', 'connectAll'))
    } catch (e) {
      notify(errorText(e), true)
    }
  }
  if (import.meta.env.MODE === 'vscode' && !clusters.length) {
    return <EditorWelcome add={add} sample={sample} restricted={catalog.scope === 'Restricted Mode'} />
  }
  return (
    <div className="fleet">
      <div className="page-head">
        <div>
          <h1>
            Clusters <span className="total">{clusters.length}</span>
          </h1>
          <p>
            {import.meta.env.MODE === 'vscode' ? (
              connected +
              ' connected · ' +
              clusters.length +
              (clusters.length === 1 ? ' local context' : ' local contexts')
            ) : (
              <>
                {connected} connected across {regions.length} regions <span className="middot">·</span>{' '}
                {clusters.filter((c) => c.provider === 'OKE').length} OKE and{' '}
                {clusters.filter((c) => c.provider === 'OMK').length} OMK contexts
              </>
            )}
          </p>
        </div>
        <div className="actions">
          <button title="Rescan local files" className="kd-btn" onClick={reload}>
            <FolderOpen /> Rescan
          </button>
          <button className="kd-btn" onClick={add}>
            <Plus /> Add context
          </button>
          <button className="kd-btn strong" disabled={catalog.probing} onClick={probe}>
            {catalog.probing ? (
              <>
                <RefreshCw className="spin" /> Checking…
              </>
            ) : (
              <>
                <PlugZap /> Connect all
              </>
            )}
          </button>
        </div>
      </div>
      {catalog.kubectlAvailable === false && (
        <div className="warning">
          Install kubectl in your local tools path, then reopen KubeDeck to connect. You can explore the
          sample cluster now.
        </div>
      )}
      {catalog.error && <div className="warning">{catalog.error}</div>}
      <div className="regions">
        {regions.slice(0, 6).map((r) => {
          const group = clusters.filter((c) => displayRegion(c.region) === r),
            up = group.filter((c) => states[c.id]?.status === 'connected').length
          return (
            <button
              className={
                'region-card ' +
                (import.meta.env.MODE === 'vscode'
                  ? 'teal'
                  : r === 'Phoenix'
                    ? 'sand'
                    : r === 'Mumbai'
                      ? 'blue'
                      : 'teal') +
                (region === r ? ' chosen' : '')
              }
              key={r}
              onClick={() => setRegion(region === r ? '' : r)}
              aria-pressed={region === r}
            >
              <Skyline place={r} />
              <span className="region-top">
                <b>{r}</b>
                <small>{group[0].region || 'Local'}</small>
              </span>
              <span className="region-text">
                <strong>{group.length}</strong> contexts <span className="middot">·</span>{' '}
                <i className={'dot ' + (up ? 'up' : '')} />
                {up} connected
              </span>
            </button>
          )
        })}
      </div>
      <div className="toolbar">
        <label className="searchbox">
          <Search />
          <input value={query} placeholder="Filter contexts…" onChange={(e) => setQuery(e.target.value)} />
          {query && (
            <button onClick={() => setQuery('')}>
              <X size={14} />
            </button>
          )}
        </label>
        <select aria-label="Cluster type" value={provider} onChange={(e) => setProvider(e.target.value)}>
          <option value="">All types</option>
          {[...new Set(clusters.map((c) => c.provider))].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select aria-label="Environment" value={env} onChange={(e) => setEnv(e.target.value)}>
          <option value="">All environments</option>
          {[...new Set(clusters.map((c) => c.environment).filter(Boolean))].map((x) => (
            <option key={x} value={x}>
              {human(x)}
            </option>
          ))}
        </select>
        <select
          aria-label="Configured namespace"
          title="Filter by the namespace configured in each context"
          className="fleet-namespace"
          value={namespace}
          onChange={(e) => setNamespace(e.target.value)}
        >
          <option value="">All namespaces</option>
          {[...new Set(clusters.map((c) => c.namespace).filter(Boolean))].sort().map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <select aria-label="Connection status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          <option value="connected">Connected</option>
          <option value="failed">Unavailable</option>
          <option value="idle">Not checked</option>
          <option value="connecting">Checking</option>
        </select>
        <button
          className={'kd-btn icon-btn ' + (star ? 'pressed' : '')}
          aria-label="Show favorites"
          title="Show favorites"
          onClick={() => setStar(!star)}
        >
          <Star fill={star ? 'currentColor' : 'none'} />
        </button>
        {regions.length > 3 && (
          <select value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Region">
            <option value="">All regions</option>
            {regions.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        )}
        {(region || query || env || provider || namespace || status || star) && (
          <button className="link" onClick={reset}>
            Clear filters
          </button>
        )}
        <span className="push hint">
          {rows.length} of {clusters.length}
        </span>
      </div>
      <section className="surface table-scroll">
        <table className="kd-table fleet-table">
          <thead>
            <tr>
              <th aria-label="Pinned" />
              <th>
                <button onClick={() => setDesc(!desc)}>
                  Context <ChevronsUpDown size={13} />
                </button>
              </th>
              <th>Environment</th>
              <th>Region</th>
              <th>Connection</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => {
              const s = states[c.id],
                pin = pins.includes(c.id),
                connected = s?.status === 'connected'
              return (
                <tr key={c.id} onClick={() => setInspect(c)}>
                  <td>
                    <button
                      className={'favorite ' + (pin ? 'active' : '')}
                      title={pin ? 'Unpin' : 'Pin context'}
                      onClick={(e) => {
                        e.stopPropagation()
                        const n = pin ? pins.filter((i) => i !== c.id) : [...pins, c.id]
                        setPins(n)
                        save('pins', n)
                      }}
                    >
                      <Star size={15} fill={pin ? 'currentColor' : 'none'} />
                    </button>
                  </td>
                  <td>
                    <button
                      className="context-name"
                      onClick={(e) => {
                        e.stopPropagation()
                        open(c)
                      }}
                    >
                      {providerGlyph(c.provider)}
                      <span>
                        <b title={getName(c)}>{getName(c)}</b>
                        <small>
                          {c.provider}
                          {c.multiContext ? ' · ' + c.source : ''}
                          {s?.version ? '  ·  ' + s.version : ''}
                        </small>
                      </span>
                    </button>
                  </td>
                  <td>
                    <span className={'env ' + c.environment}>{human(c.environment)}</span>
                  </td>
                  <td>{displayRegion(c.region)}</td>
                  <td>
                    {s?.via
                      ? 'Verified tunnel'
                      : c.connection === 'direct'
                        ? 'Direct'
                        : c.connection === 'ssh'
                          ? 'SSH tunnel'
                          : 'Local tunnel'}
                  </td>
                  <td>
                    <Pill state={s} />
                  </td>
                  <td>
                    <button
                      className={'row-open ' + (connected ? 'ready' : '')}
                      disabled={s?.status === 'connecting'}
                      onClick={(e) => {
                        e.stopPropagation()
                        open(c)
                      }}
                    >
                      {connected
                        ? 'Open'
                        : s?.status === 'failed'
                          ? 'Retry'
                          : s?.status === 'connecting'
                            ? 'Checking'
                            : 'Connect'}
                      <ChevronRight size={14} />
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!rows.length && (
          <div className="empty">
            <Database />
            <b>{clusters.length ? 'No matching contexts' : 'No local contexts found'}</b>
            <button className="link" onClick={clusters.length ? reset : add}>
              {clusters.length
                ? 'Clear filters'
                : import.meta.env.MODE === 'vscode'
                  ? 'Choose a kubeconfig'
                  : 'Add a local path'}
            </button>
          </div>
        )}
      </section>
      <footer className="fleet-footer">
        <span>
          <LockKeyhole size={13} /> Configurations stay on this device
        </span>
        <button className="link" onClick={sample}>
          Explore sample cluster <ArrowUpRight size={13} />
        </button>
      </footer>
      {inspect && (
        <div className="scrim" onMouseDown={() => setInspect(undefined)}>
          <section
            className="dialog"
            role="dialog"
            aria-label="Context details"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dialog-title">
              <h2>Context details</h2>
              <button onClick={() => setInspect(undefined)}>
                <X size={19} />
              </button>
            </div>
            <div className="context-summary">
              {providerGlyph(inspect.provider)}
              <b>{getName(inspect)}</b>
            </div>
            <dl className="details">
              {Object.entries({
                'Context ID': inspect.id,
                Context: inspect.context,
                File: inspect.source,
                Region: inspect.region,
                Type: inspect.provider,
                Environment: human(inspect.environment),
                Namespace: inspect.namespace,
                Authentication: inspect.auth,
                Connection: inspect.connection + (inspect.localPort ? ' · ' + inspect.localPort : ''),
                ...(states[inspect.id]?.via
                  ? { 'Verified route': clusters.find((c) => c.id === states[inspect.id].via)?.source }
                  : {}),
                Version: states[inspect.id]?.version || '—',
              }).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v || '—'}</dd>
                </div>
              ))}
            </dl>
            {states[inspect.id]?.error && <p className="warning">{states[inspect.id].error}</p>}
            <div className="actions end">
              <button
                className="kd-btn"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(inspect.id)
                    notify('Context ID copied')
                  } catch {
                    notify('Clipboard unavailable. Select and copy the context ID manually.', true)
                  }
                }}
              >
                <Clipboard /> Copy ID
              </button>
              <button
                className="kd-btn strong"
                onClick={() => {
                  setInspect(undefined)
                  open(inspect)
                }}
              >
                Open cluster <ArrowUpRight />
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
