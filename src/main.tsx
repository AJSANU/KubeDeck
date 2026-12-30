import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  AlertCircle,
  ArrowRightLeft,
  Blocks,
  Box,
  Boxes,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Cpu,
  FolderOpen,
  Gauge,
  GitBranch,
  HardDrive,
  KeyRound,
  Layers,
  LayoutDashboard,
  Moon,
  Network,
  Palette,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Settings2,
  ShieldCheck,
  SquareTerminal,
  Sun,
  X,
} from 'lucide-react'
import {
  call,
  resetSnapshots,
  searchSnapshot,
  type Cluster,
  type Catalog,
  demo,
  errorText,
  getName,
  displayRegion,
  save,
  stored,
} from './api'
import Fleet, { human, providerGlyph } from './Fleet'
import Reference from './Reference'
import NamespacePicker from './NamespacePicker'
import './style.css'
import { Appearance, Switch, useAppearance } from './Appearance'
import { inEditor, reportEditorState } from './editor'
import { configPicker } from './desktop'
const Resources = lazy(() => import('./ResourceBrowser'))
const Tools = lazy(() => import('./Tools'))
const Compare = lazy(() => import('./Compare'))
const Diagnostics = lazy(() => import('./Diagnostics'))
const Overview = lazy(() => import('./Overview'))
const LogExplorer = lazy(() => import('./LogExplorer'))
type Link = [string, string, typeof Box, Record<string, string>?]
const sections: [string, Link[]][] = [
  [
    'Workspace',
    [
      ['fleet', 'Clusters', Layers],
      ['compare', 'Compare clusters', ArrowRightLeft],
    ],
  ],
  [
    'Cluster',
    [
      ['overview', 'Overview', LayoutDashboard],
      ['nodes', 'Nodes', Server],
      ['namespaces', 'Namespaces', Boxes],
      [
        'workloads',
        'Workloads',
        Box,
        {
          pods: 'Pods',
          deployments: 'Deployments',
          statefulsets: 'StatefulSets',
          daemonsets: 'DaemonSets',
          replicasets: 'ReplicaSets',
          replicationcontrollers: 'Replication controllers',
          jobs: 'Jobs',
          cronjobs: 'CronJobs',
          'rollouts.argoproj.io': 'Argo rollouts',
        },
      ],
      [
        'network',
        'Network',
        Network,
        {
          services: 'Services',
          endpoints: 'Endpoints',
          endpointslices: 'Endpoint slices',
          ingresses: 'Ingresses',
          ingressclasses: 'Ingress classes',
          networkpolicies: 'Network policies',
          'gateways.gateway.networking.k8s.io': 'Gateways',
          'httproutes.gateway.networking.k8s.io': 'HTTP routes',
          forwards: 'Port forwards',
        },
      ],
      [
        'storage',
        'Storage',
        HardDrive,
        {
          persistentvolumeclaims: 'Volume claims',
          persistentvolumes: 'Persistent volumes',
          storageclasses: 'Storage classes',
          volumeattachments: 'Volume attachments',
          csidrivers: 'CSI drivers',
        },
      ],
      [
        'configuration',
        'Configuration',
        Settings2,
        {
          configmaps: 'ConfigMaps',
          secrets: 'Secrets',
          resourcequotas: 'Resource quotas',
          limitranges: 'Limit ranges',
          horizontalpodautoscalers: 'Horizontal autoscalers',
          'verticalpodautoscalers.autoscaling.k8s.io': 'Vertical autoscalers',
          poddisruptionbudgets: 'Disruption budgets',
          priorityclasses: 'Priority classes',
          runtimeclasses: 'Runtime classes',
          leases: 'Leases',
          mutatingwebhookconfigurations: 'Mutating webhooks',
          validatingwebhookconfigurations: 'Validating webhooks',
          validatingadmissionpolicies: 'Admission policies',
        },
      ],
      [
        'access',
        'Access control',
        KeyRound,
        {
          permissions: 'Permissions',
          serviceaccounts: 'Service accounts',
          roles: 'Roles',
          rolebindings: 'Role bindings',
          clusterroles: 'Cluster roles',
          clusterrolebindings: 'Cluster role bindings',
        },
      ],
      [
        'apiTypes',
        'Custom resources',
        Blocks,
        {
          api: 'API explorer',
          customresourcedefinitions: 'Resource definitions',
          resourceclaims: 'Resource claims',
          resourceclaimtemplates: 'Claim templates',
          deviceclasses: 'Device classes',
          resourceslices: 'Resource slices',
        },
      ],
      ['helm', 'Helm', Boxes],
      ['events', 'Events', Activity],
      ['logs', 'Logs', ScrollText],
    ],
  ],
  [
    'Insights',
    [
      ['signals', 'Health signals', Gauge],
      ['capacity', 'GPU planner', Cpu],
      ['topology', 'Topology', GitBranch],
    ],
  ],
]

const pages = Object.fromEntries([
  ...sections.flatMap(([, links]) =>
    links.flatMap(([id, title, , sub]) => (sub ? Object.entries(sub) : [[id, title]])),
  ),
  ['create', 'Create resource'],
  ['settings', 'Preferences'],
])
const tools = ['api', 'helm', 'permissions', 'forwards', 'create'],
  diagnostic = ['signals', 'capacity', 'topology']
const label = (p: string) => pages[p] || p
const isGlobal = (p: string) => ['fleet', 'settings', 'compare'].includes(p)
const findGroup = (p: string) => sections.flatMap((s) => s[1]).find(([id, , , sub]) => id === p || sub?.[p])
const activeLink = (p: string) => findGroup(p)?.[0]
const initialCatalog: Catalog = { clusters: [], states: {}, allowWrites: false }
type Modal = 'search' | 'switch' | 'add' | 'connect' | 'error' | 'settings' | ''
class Boundary extends Component<{ children: ReactNode }, { message: string }> {
  state = { message: '' }
  static getDerivedStateFromError(error: any) {
    return { message: errorText(error) }
  }
  render() {
    return this.state.message ? (
      <div className="empty">
        <AlertCircle />
        <b>This panel couldn’t be displayed.</b>
        {this.state.message}
        <button className="kd-btn" onClick={() => this.setState({ message: '' })}>
          Try again
        </button>
      </div>
    ) : (
      this.props.children
    )
  }
}
function App() {
  const [cat, setCat] = useState<Catalog>(initialCatalog),
    [active, setActive] = useState<Cluster>(),
    [page, setPage] = useState('fleet'),
    [focus, setFocus] = useState(''),
    [scope, setScope] = useState(''),
    [names, setNames] = useState<string[]>([]),
    [discovery, setDiscovery] = useState<'loading' | 'limited' | 'ready'>('loading'),
    [discoveryVersion, setDiscoveryVersion] = useState(0),
    [busy, setBusy] = useState(true)
  const [modal, setModal] = useState<Modal>(''),
    [query, setQuery] = useState(''),
    [attempt, setAttempt] = useState<Cluster>(),
    [problem, setProblem] = useState(''),
    [path, setPath] = useState(''),
    [addBusy, setAddBusy] = useState(false)
  const appearance = useAppearance()
  const [workspacePrefs, setWorkspacePrefs] = useState(false)
  const [ref, setRef] = useState(() => stored('ref', window.innerWidth > 1140)),
    [consoleMode, setConsoleMode] = useState(false),
    [collapsed, setCollapsed] = useState(() => stored('collapsed', false)),
    [mobile, setMobile] = useState(false)
  const [exp, setExp] = useState<string[]>([]),
    [tick, setTick] = useState(0),
    [interval, setIntervalMs] = useState<number>(() => stored('interval', 0))
  const [toast, setToast] = useState<{ s: string; e: boolean }>(),
    noticeTimer = useRef<number>(0),
    request = useRef(0),
    nextPage = useRef('overview'),
    content = useRef<HTMLElement>(null)
  const [tabs, setTabs] = useState<string[]>(['overview'])
  const cluster = active?.id === 'demo' ? demo : cat.clusters.find((c) => c.id === active?.id)
  const lastNamespace = useRef(new Map<string, string>())
  const managedNamespace = !inEditor && cluster?.provider === 'OMK' && cluster.namespace !== 'default'
  const allowed = !!cluster && cluster.id !== 'demo' && cat.allowWrites
  const notify = useCallback((s: string, e = false) => {
    setToast({ s, e })
    window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setToast(undefined), 4200)
  }, [])
  function show(m: Modal) {
    if (inEditor && m === 'add') {
      void pickInEditor()
      return
    }
    if (m === 'settings') setWorkspacePrefs(false)
    setQuery('')
    setProblem('')
    setModal(m)
    setMobile(false)
  }
  function dismiss() {
    request.current++
    setModal('')
    setProblem('')
  }
  function setPanel(on: boolean, terminal = false) {
    setRef(on)
    setConsoleMode(terminal)
    save('ref', on)
    setMobile(false)
  }
  function choose(c: Cluster, target = 'overview') {
    resetSnapshots()
    setActive(c)
    const nextScope = lastNamespace.current.get(c.id) ?? (c.namespace === 'default' ? '' : c.namespace)
    setScope(nextScope)
    if (cluster?.id !== c.id) {
      setNames(c.namespace ? [c.namespace] : [])
      setDiscovery('loading')
    }
    setFocus('')
    setPage(target)
    setTabs([...new Set(['overview', target])])
    setModal('')
    setMobile(false)
    setTick((x) => x + 1)
    const group = activeLink(target)
    setExp(group ? [group] : [])
    content.current?.scrollTo(0, 0)
  }
  function selectNamespace(value: string) {
    if (!cluster || (!value && managedNamespace)) return
    lastNamespace.current.set(cluster.id, value)
    setScope(value)
    setFocus('')
  }
  const nav = useCallback(
    (p: string, name?: string) => {
      if (!isGlobal(p) && !cluster) {
        nextPage.current = p
        show('switch')
        return
      }
      setModal('')
      setPage(p)
      setFocus(name || '')
      setMobile(false)
      if (!isGlobal(p)) {
        setTabs((old) => (old.includes(p) ? old : [...old.slice(-7), p]))
        const g = activeLink(p)
        if (g) setExp((old) => [...new Set([...old, g])])
      }
      content.current?.scrollTo(0, 0)
    },
    [cluster?.id],
  )
  async function open(c: Cluster, target = 'overview') {
    if (c.id === 'demo') {
      choose(c, target)
      return
    }
    if (cat.states[c.id]?.status === 'connected' && Date.now() - (cat.states[c.id].checked || 0) < 90000) {
      choose(c, target)
      return
    }
    const nonce = ++request.current
    setAttempt(c)
    show('connect')
    try {
      const s = await call(c.id, 'connect')
      setCat((old) => ({ ...old, states: { ...old.states, [c.id]: s } }))
      if (nonce !== request.current) return
      if (s.status === 'connected') choose(c, target)
      else {
        setProblem(s.error || 'Could not connect.')
        setModal('error')
        nextPage.current = target
      }
    } catch (e) {
      if (nonce === request.current) {
        setProblem(errorText(e))
        setModal('error')
      }
    }
  }
  async function load(rescan = false, first = false) {
    try {
      const d: Catalog = await call('', rescan ? 'rescan' : 'catalog')
      setCat(d)
      if (first && d.initial) {
        const c = d.initial === 'demo' ? demo : d.clusters.find((c) => c.id === d.initial)
        if (c) void open(c)
      }
      if (rescan) {
        notify('Rescanned · ' + d.clusters.length + ' contexts')
        if (active && active.id !== 'demo' && !d.clusters.some((c) => c.id === active.id)) {
          setActive(undefined)
          setPage('fleet')
        }
      }
    } catch (e) {
      notify(errorText(e), true)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void load(false, true)
  }, [])
  useEffect(() => {
    if (!cat.probing) return
    const timer = setTimeout(() => void load(), 1050)
    return () => clearTimeout(timer)
  }, [cat])
  useEffect(() => {
    if (modal !== 'add' || !configPicker) return
    const picked = (event: Event) => {
      const chosen = (event as CustomEvent).detail
      if (typeof chosen === 'string' && chosen.startsWith('/')) setPath(chosen)
    }
    window.addEventListener('kubedeck:config', picked)
    return () => window.removeEventListener('kubedeck:config', picked)
  }, [modal])
  useEffect(() => {
    document.title = (page === 'fleet' ? 'Clusters' : label(page)) + ' · KubeDeck'
  }, [page])
  useEffect(() => {
    if (!cluster) return
    let ok = true
    if (managedNamespace) {
      setNames([cluster.namespace])
      setDiscovery('limited')
      return
    }
    setDiscovery('loading')
    call(cluster.id, 'list', { resource: 'namespaces', limit: 2000 })
      .then((d) => {
        if (!ok) return
        const found: string[] = d.items.map((x: any) => x.metadata?.name).filter(Boolean)
        setNames([...new Set([...found, cluster.namespace])].filter(Boolean).sort())
        setDiscovery(d.truncated || !found.length ? 'limited' : 'ready')
      })
      .catch(() => {
        if (!ok) return
        setNames([cluster.namespace])
        setDiscovery('limited')
      })
    return () => {
      ok = false
    }
  }, [cluster?.id, cluster?.namespace, managedNamespace, discoveryVersion])
  useEffect(() => {
    if (!interval || isGlobal(page) || !cluster) return
    const timer = setInterval(() => {
      if (!document.hidden && !modal) {
        resetSnapshots()
        setTick((x) => x + 1)
      }
    }, interval * 1000)
    return () => clearInterval(timer)
  }, [interval, page, cluster?.id, modal])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        show('search')
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        setPanel(true, true)
      }
      if (e.key === 'Escape') {
        if (modal) dismiss()
        else setMobile(false)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [modal])
  const switcher = () => {
    nextPage.current = 'overview'
    show('switch')
  }
  const switchLabel =
    cluster?.id === 'demo'
      ? 'Sandbox'
      : cluster
        ? cluster.environment
          ? human(cluster.environment) +
            ' · ' +
            (!inEditor && cluster.provider === 'OMK'
              ? 'Managed'
              : cluster.connection === 'direct'
                ? 'Direct'
                : 'Tunnel')
          : getName(cluster)
        : cat.scope || (inEditor ? 'Kubernetes' : 'Biometrics')
  const common = {
    clusterId: cluster?.id || '',
    namespace: scope,
    refresh: tick,
    allowWrites: allowed,
    onNavigate: nav,
    notify,
  }
  const activePage = !isGlobal(page) && !!cluster
  const list = cat.clusters
    .filter((c) =>
      [getName(c), c.context, c.provider, c.environment, c.region, displayRegion(c.region)]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(cat.states[b.id]?.status === 'connected') - Number(cat.states[a.id]?.status === 'connected'),
    )
  const hits = modal === 'search' && cluster ? searchSnapshot(cluster.id, scope, query) : []
  const matches = Object.keys(pages).filter((id) =>
    [id, label(id)].join(' ').toLowerCase().includes(query.toLowerCase()),
  )
  const toggleSide = () => {
    if (window.innerWidth < 930) setMobile((x) => !x)
    else {
      setCollapsed(!collapsed)
      save('collapsed', !collapsed)
    }
  }
  async function pickInEditor() {
    try {
      const next = await call('', 'pickConfigs')
      if (!next) return
      resetSnapshots()
      setCat(next)
      nav('fleet')
      notify(
        next.added ? 'Local contexts added for this tab.' : 'No new contexts found. Check your selection.',
        !next.added,
      )
    } catch (error) {
      notify(errorText(error), true)
    }
  }
  useEffect(() => {
    if (!inEditor || busy) return
    const receive = ({ data }: MessageEvent) => {
      if (data?.type !== 'command') return
      switch (data.command) {
        case 'search':
          show('search')
          break
        case 'console':
          setPanel(true, true)
          break
        case 'sample':
          choose(demo)
          break
        case 'pick':
          void pickInEditor()
          break
        case 'access':
          void load()
          break
        case 'context': {
          const c = cat.clusters.find((c) => c.id === data.id)
          if (c) void open(c)
          break
        }
        case 'refresh':
          resetSnapshots()
          if (page === 'fleet') void load(true)
          else {
            setTick((x) => x + 1)
            setDiscoveryVersion((x) => x + 1)
          }
          break
        case 'navigate':
          if (Object.hasOwn(pages, data.page)) nav(data.page)
          break
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  })
  useEffect(() => {
    if (!busy) reportEditorState('ready')
  }, [busy])
  useEffect(() => {
    reportEditorState('active', cluster?.id)
  }, [cluster?.id])
  const add = async () => {
    setAddBusy(true)
    setProblem('')
    try {
      const r = await call('', 'addPath', { path })
      if (r.error) throw Error(r.error)
      if (!r.added)
        throw Error('No new contexts found. The file may already be listed, invalid or unreadable.')
      setCat(r)
      notify(r.added + ' new contexts added for this session')
      setPath('')
      nav('fleet')
    } catch (e) {
      setProblem(errorText(e))
    } finally {
      setAddBusy(false)
    }
  }
  return (
    <div
      className={
        'shell ' +
        (collapsed ? 'narrow ' : '') +
        (mobile ? 'mobile-open ' : '') +
        (appearance.value.compact ? 'dense ' : '') +
        (ref ? 'has-ref' : '')
      }
    >
      {mobile && <div className="mobile-shade" onClick={() => setMobile(false)} />}
      <aside className="sidebar">
        <div className="brand">
          <img
            src={inEditor ? document.querySelector<HTMLLinkElement>('link[rel=icon]')?.href : '/logo.svg'}
            width="30"
            height="30"
            alt=""
          />
          <b>KubeDeck</b>
          <button title="Collapse sidebar" onClick={toggleSide}>
            <PanelLeft size={17} />
          </button>
        </div>
        <button
          className="switcher"
          onClick={switcher}
          title={cluster ? getName(cluster) : 'Switch cluster'}
          aria-label="Switch cluster"
        >
          <span className="switch-icon">{cluster ? <Server /> : <Layers />}</span>
          <span>
            <small>
              {cluster
                ? cluster.id === 'demo'
                  ? 'Sample cluster'
                  : cluster.provider + ' · ' + displayRegion(cluster.region)
                : 'Workspace'}
            </small>
            <b>{switchLabel}</b>
          </span>
          <ChevronsUpDown size={15} />
        </button>
        <nav>
          {sections.map(([group, links]) => (
            <div className="nav-group" key={group}>
              <h4>{group}</h4>
              {links.map(([id, title, Icon, sub]) => {
                const expanded = exp.includes(id),
                  selected = activeLink(page) === id
                return (
                  <div key={id}>
                    <button
                      title={title}
                      className={
                        'nav-item ' + (selected && (!sub || !expanded || collapsed) ? 'current' : '')
                      }
                      onClick={() => {
                        if (sub) {
                          if (collapsed) {
                            setCollapsed(false)
                            save('collapsed', false)
                          }
                          setExp((old) =>
                            expanded && !collapsed ? old.filter((x) => x !== id) : [...old, id],
                          )
                        } else nav(id)
                      }}
                    >
                      <Icon size={16} />
                      <span>{title}</span>
                      {sub ? (
                        <ChevronRight size={14} className={expanded ? 'turned' : ''} />
                      ) : id === 'fleet' ? (
                        <em>{cat.clusters.length}</em>
                      ) : null}
                    </button>
                    {sub && expanded && (
                      <div className="subnav">
                        {Object.entries(sub).map(([key, name]) => (
                          <button
                            key={key}
                            className={page === key ? 'current' : ''}
                            onClick={() => nav(key)}
                          >
                            {name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </nav>
        <div className="nav-bottom">
          <button className="nav-item" title="Preferences" onClick={() => show('settings')}>
            <Settings2 size={16} />
            <span>Preferences</span>
          </button>
          <button
            className="local-note"
            title="Connection settings"
            onClick={() => {
              show('settings')
              setWorkspacePrefs(true)
            }}
          >
            <ShieldCheck size={17} />
            <span>
              Local session<small>{cat.allowWrites ? 'Changes enabled' : 'Read-only access'}</small>
            </span>
            <i />
          </button>
        </div>
      </aside>
      <div className="workspace">
        <header className="appbar">
          <button title="Toggle sidebar" className="menu-btn" onClick={toggleSide}>
            <PanelLeft size={18} />
          </button>
          <div className="crumb">
            <span>{cat.scope || (inEditor ? 'Kubernetes' : 'Biometrics')}</span>
            <ChevronRight size={14} />
            <b>
              {activePage
                ? activeLink(page) && findGroup(page)?.[3]
                  ? findGroup(page)?.[1]
                  : label(page)
                : label(page)}
            </b>
          </div>
          <div className="bar-actions">
            <button className="quick" aria-label="Search KubeDeck" onClick={() => show('search')}>
              <Search size={15} />
              <span>Search KubeDeck</span>
              {!inEditor && <kbd>⌘ K</kbd>}
            </button>
            <button title="New resource" aria-label="Create resource" onClick={() => nav('create')}>
              <Plus />
            </button>
            <button
              title="Appearance"
              className="ap-quick"
              aria-label="Appearance"
              onClick={() => show('settings')}
            >
              <Palette />
            </button>
            <button title="Toggle color theme" aria-label="Toggle color theme" onClick={appearance.toggle}>
              {appearance.dark ? <Sun /> : <Moon />}
            </button>
            <button
              className={'ref-btn ' + (ref ? 'on' : '')}
              title="Toggle kubectl reference"
              aria-label="Toggle kubectl reference"
              onClick={() => setPanel(!ref)}
            >
              <SquareTerminal />
              <span>kubectl</span>
              <PanelRight />
            </button>
          </div>
        </header>
        <div className="workspace-inner">
          <main ref={content}>
            {busy ? (
              <div className="empty">
                <span className="loading loading-spinner" />
                Reading local contexts…
              </div>
            ) : page === 'fleet' ? (
              <Fleet
                catalog={cat}
                open={(c) => open(c)}
                update={setCat}
                reload={() => load(true)}
                notify={notify}
                add={() => show('add')}
                sample={() => choose(demo)}
              />
            ) : (
              <>
                {activePage && tabs.length > 1 && (
                  <div className="tabs-row">
                    {tabs.map((k) => (
                      <div key={k} className={page === k ? 'selected' : ''}>
                        <button onClick={() => nav(k)}>{label(k)}</button>
                        {k !== 'overview' && (
                          <button
                            title={'Close ' + label(k)}
                            onClick={() => {
                              setTabs((t) => t.filter((x) => x !== k))
                              if (k === page) nav('overview')
                            }}
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <div className="page-head">
                  <div>
                    <h1>{label(page)}</h1>
                    {activePage && cluster && (
                      <button className="subtitle" onClick={switcher}>
                        <i
                          className={
                            'dot ' +
                            (cluster.id === 'demo' || cat.states[cluster.id]?.status === 'connected'
                              ? 'up'
                              : '')
                          }
                        />
                        {cluster.id === 'demo' ? 'Sample data' : cluster.provider}
                        <span>·</span>
                        {getName(cluster)}
                        <ChevronDown size={13} />
                      </button>
                    )}
                  </div>
                  {activePage && (
                    <div className="actions">
                      {cluster?.id === 'demo' && <span className="env ppe">Offline sample</span>}
                      {cluster?.environment === 'prod' && <span className="env prod">Production</span>}
                      <NamespacePicker
                        value={scope}
                        names={[...new Set([...names, scope])].filter(Boolean)}
                        onChange={selectNamespace}
                        loading={discovery === 'loading'}
                        limited={discovery === 'limited'}
                        allowAll={!managedNamespace}
                      />
                      <div className="refresher">
                        <button
                          title="Refresh view"
                          aria-label="Refresh"
                          onClick={() => {
                            resetSnapshots()
                            setTick((x) => x + 1)
                            setDiscoveryVersion((v) => v + 1)
                            notify('Refresh requested')
                          }}
                        >
                          <RefreshCw size={15} />
                        </button>
                        <select
                          aria-label="Auto refresh"
                          title="Auto refresh"
                          value={interval}
                          onChange={(e) => {
                            setIntervalMs(+e.target.value)
                            save('interval', +e.target.value)
                          }}
                        >
                          <option value={0}>Off</option>
                          {[15, 30, 60, 120].map((n) => (
                            <option key={n} value={n}>
                              {n}s
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                </div>
                <Boundary key={[page, cluster?.id, inEditor && page === 'pods' ? '' : scope].join('/')}>
                  <Suspense
                    fallback={
                      <div className="empty">
                        <span className="loading loading-spinner" />
                        Opening {label(page)}…
                      </div>
                    }
                  >
                    {page === 'compare' ? (
                      <Compare {...common} clusters={cat.clusters} />
                    ) : !cluster ? (
                      <div className="empty">
                        <button onClick={switcher}>Select a cluster</button>
                      </div>
                    ) : page === 'overview' ? (
                      <Overview {...common} />
                    ) : tools.includes(page) ? (
                      <Tools {...common} page={page} />
                    ) : diagnostic.includes(page) ? (
                      <Diagnostics {...common} page={page} />
                    ) : page === 'logs' ? (
                      <LogExplorer {...common} />
                    ) : (
                      <Resources
                        {...common}
                        title={label(page)}
                        focusName={focus}
                        resource={page}
                        clusterLabel={getName(cluster)}
                        onNamespace={(ns) => {
                          selectNamespace(ns)
                          if (page === 'namespaces') nav('pods')
                        }}
                      />
                    )}
                  </Suspense>
                </Boundary>
              </>
            )}
          </main>
          {ref && (
            <Reference
              key={(cluster?.id || 'none') + (consoleMode ? 'console' : 'guide') + scope}
              cluster={cluster}
              namespace={scope}
              page={page}
              close={() => setPanel(false)}
              notify={notify}
              startConsole={consoleMode}
            />
          )}
        </div>
      </div>
      {modal && (
        <div className="scrim" onMouseDown={dismiss}>
          <section
            className={modal === 'settings' ? 'dialog kd-preferences' : 'dialog'}
            role="dialog"
            aria-modal="true"
            aria-label={modal}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dialog-title">
              <h2>
                {
                  {
                    search: 'Search KubeDeck',
                    switch: 'Choose a cluster',
                    add: 'Add a local context',
                    connect: 'Connecting',
                    error: 'Connection unavailable',
                    settings: 'Preferences',
                  }[modal]
                }
              </h2>
              <button aria-label="Close dialog" onClick={dismiss}>
                <X size={19} />
              </button>
            </div>
            {(modal === 'search' || modal === 'switch') && (
              <>
                <label className="searchbox">
                  <Search />
                  <input
                    autoFocus
                    value={query}
                    placeholder={modal === 'switch' ? 'Filter local clusters…' : 'Search clusters and views…'}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (modal === 'search' && matches.length)
                          matches[0] === 'settings' ? show('settings') : nav(matches[0])
                        else if (hits[0])
                          nav(hits[0].resource, hits[0].ns ? hits[0].ns + '/' + hits[0].name : hits[0].name)
                        else if (list[0]) open(list[0], modal === 'switch' ? nextPage.current : 'overview')
                      }
                    }}
                  />
                </label>
                <div className="pick-list">
                  {modal === 'search' && matches.length > 0 && (
                    <>
                      <h3>Views</h3>
                      {matches.slice(0, query ? 50 : 6).map((id) => (
                        <button key={id} onClick={() => (id === 'settings' ? show('settings') : nav(id))}>
                          <LayoutDashboard size={16} />
                          {label(id)}
                          <ChevronRight size={14} />
                        </button>
                      ))}
                    </>
                  )}
                  {hits.length > 0 && (
                    <>
                      <h3>Recently loaded resources</h3>
                      {hits.map((hit) => (
                        <button
                          key={hit.resource + '/' + hit.ns + '/' + hit.name}
                          onClick={() => nav(hit.resource, hit.ns ? hit.ns + '/' + hit.name : hit.name)}
                        >
                          <Box size={16} />
                          <span>
                            {hit.name}
                            <small>
                              {hit.resource} · {hit.ns || 'Cluster'}
                            </small>
                          </span>
                          <ChevronRight size={14} />
                        </button>
                      ))}
                    </>
                  )}
                  <h3>Local contexts</h3>
                  {list.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => open(c, modal === 'switch' ? nextPage.current : 'overview')}
                    >
                      {providerGlyph(c.provider)}
                      <span>
                        {getName(c)}
                        <small>
                          {c.provider} · {displayRegion(c.region)} · {human(c.environment)}
                        </small>
                      </span>
                      <i className={'dot ' + (cat.states[c.id]?.status === 'connected' ? 'up' : '')} />
                    </button>
                  ))}
                  {!list.length && <div className="hint">No matching contexts</div>}
                </div>
                <div className="actions end">
                  <button
                    className="link"
                    onClick={() => choose(demo, modal === 'switch' ? nextPage.current : 'overview')}
                  >
                    Open sample
                  </button>
                  <button className="kd-btn" onClick={() => show('add')}>
                    <Plus /> Add context
                  </button>
                </div>
              </>
            )}
            {modal === 'add' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  add()
                }}
              >
                <p className="explain">
                  Enter a trusted kubeconfig file or folder on this computer. KubeDeck reads it in place and
                  keeps the path for this session only.
                </p>
                <label className="field-label">
                  Local path
                  <input
                    className="kd-input"
                    autoFocus
                    placeholder="~/.kube/my-context"
                    value={path}
                    onChange={(e) => setPath(e.target.value)}
                  />
                </label>
                {configPicker && (
                  <button type="button" className="kd-btn" onClick={() => configPicker?.postMessage(null)}>
                    <FolderOpen /> Choose file…
                  </button>
                )}
                <p className="hint">
                  {configPicker ? (
                    'Use the file picker or enter a local path. '
                  ) : (
                    <>
                      For repeated use, start with <code>--config PATH</code>.{' '}
                    </>
                  )}
                  Kubeconfig files can invoke credential plugins. Use files from trusted sources only.
                </p>
                {problem && <div className="warning">{problem}</div>}
                <div className="actions end">
                  <button type="button" className="kd-btn" onClick={dismiss}>
                    Cancel
                  </button>
                  <button disabled={addBusy || !path.trim()} className="kd-btn strong">
                    <FolderOpen />
                    {addBusy ? 'Reading…' : 'Add context'}
                  </button>
                </div>
              </form>
            )}
            {modal === 'connect' && (
              <div className="empty">
                <span className="loading loading-spinner" />
                <b>{attempt && getName(attempt)}</b>Checking the Kubernetes API…
              </div>
            )}
            {modal === 'error' && attempt && (
              <>
                <div className="context-summary">
                  {providerGlyph(attempt.provider)}
                  <b>{getName(attempt)}</b>
                </div>
                <div className="warning">{problem}</div>
                <p className="explain">
                  {attempt.connection === 'loopback'
                    ? 'Check your local tunnel on port ' +
                      attempt.localPort +
                      ' or provide an SSH mapping. Verify that the tunnel reaches the intended cluster.'
                    : 'Check network access and your local sign-in. Your configuration file has not been changed.'}
                </p>
                <div className="actions end">
                  <button className="kd-btn" onClick={switcher}>
                    Switch cluster
                  </button>
                  <button className="kd-btn strong" onClick={() => open(attempt, nextPage.current)}>
                    Retry
                  </button>
                </div>
              </>
            )}
            {modal === 'settings' && (
              <>
                <div className="ap-tabs">
                  <button aria-pressed={!workspacePrefs} onClick={() => setWorkspacePrefs(false)}>
                    <Palette size={15} />
                    Appearance
                  </button>
                  <button aria-pressed={workspacePrefs} onClick={() => setWorkspacePrefs(true)}>
                    <Settings2 size={15} />
                    Workspace
                  </button>
                </div>
                <div className="ap-body" key={String(workspacePrefs)}>
                  {!workspacePrefs ? (
                    <Appearance appearance={appearance} />
                  ) : (
                    <div className="ap-workspace">
                      <div className="ap-line">
                        <span>Show kubectl reference</span>
                        <Switch title="Show kubectl reference" active={ref} change={() => setPanel(!ref)} />
                      </div>
                      <section>
                        <h3>
                          <ShieldCheck size={16} /> {cat.allowWrites ? 'Writes enabled' : 'Read-only mode'}
                        </h3>
                        <p>
                          {inEditor
                            ? 'Run KubeDeck: Change Session Access from the Command Palette. Access resets when this tab closes. The sample is always read-only.'
                            : cat.allowWrites
                              ? configPicker
                                ? 'Changes are enabled for all connected contexts, subject to your permissions. Choose Session → Return to Read-Only Mode… in the macOS menu bar to switch back.'
                                : 'Changes require an exact name confirmation. Restart with ./kubedeck connect to return to read-only mode.'
                              : configPicker
                                ? 'In the macOS menu bar at the top of the screen, choose Session → Enable Writes… → Restart With Writes. This applies to all connected contexts for this session. Save edits first. Restarting closes managed port forwards and clears temporary context paths.'
                                : 'To allow changes, restart with ./kubedeck connect --write.'}
                        </p>
                      </section>
                      <section>
                        <h3>Keyboard shortcuts</h3>
                        <p>
                          {inEditor ? (
                            'Open the Command Palette and choose KubeDeck: Search or KubeDeck: Open kubectl Console.'
                          ) : (
                            <>
                              <kbd>⌘ K</kbd> opens search. <kbd>⌘ J</kbd> opens the read-only console. Use
                              Ctrl on other keyboards.
                            </>
                          )}
                        </p>
                      </section>
                      <section>
                        <h3>Explore offline</h3>
                        <p>Try the dashboard, logs and diagnostics with sample data.</p>
                        <button className="kd-btn" onClick={() => choose(demo)}>
                          Open sample
                        </button>
                      </section>
                    </div>
                  )}
                </div>
                <div className="ap-footer">
                  <span>Saved on this device</span>
                  <button className="kd-btn strong" onClick={dismiss}>
                    Done
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
      {toast && (
        <div className={'notice ' + (toast.e ? 'failure' : '')} role="status">
          {toast.e ? <AlertCircle /> : <CheckCircle2 />}
          {toast.s}
          <button onClick={() => setToast(undefined)}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
