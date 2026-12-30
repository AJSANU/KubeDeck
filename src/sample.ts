// Synthetic data for local, offline UI exploration. Never read or combine cluster data here.
import { stringify } from 'yaml'
const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString()
const entity = (
  kind: string,
  name: string,
  namespace: string,
  spec: any = {},
  status: any = {},
  labels: Record<string, string> = {},
) => ({
  apiVersion: ['Deployment', 'ReplicaSet', 'DaemonSet', 'StatefulSet'].includes(kind) ? 'apps/v1' : 'v1',
  kind,
  metadata: {
    name,
    namespace: namespace || undefined,
    uid: kind + '-' + name,
    creationTimestamp: ago(8000 + name.length * 23),
    labels,
  },
  spec,
  status,
})
const editorSample = import.meta.env.MODE === 'vscode'
const apps = [
  editorSample ? 'batch-renderer' : 'passive-liveness',
  editorSample ? 'render-worker' : 'face-detection',
  'session-api',
  'orchestrator',
  editorSample ? 'catalog-service' : 'face-recognition',
  'worker',
  'control-plane',
  'metrics-agent',
  'ingress',
  'stream-consumer',
  'cache',
  'scheduler',
]
const spaces = [
  editorSample ? 'batch-jobs' : 'abis-passive',
  editorSample ? 'render-pool' : 'abis-model-fd',
  'session-api',
  'orchestrator',
  editorSample ? 'catalog-services' : 'abis-recognition',
  'worker',
  'control-plane',
  'monitoring',
  'network',
  'streaming',
  'cache',
  'kube-system',
]
const nodes = Array.from({ length: 18 }, (_, i) =>
  entity(
    'Node',
    (i < 12 ? 'gpu-a10-' : 'cpu-pool-') + String(i + 1).padStart(2, '0'),
    '',
    {},
    {
      conditions: [{ type: 'Ready', status: 'True' }],
      capacity: { cpu: '16', memory: '64Gi', pods: '110', 'nvidia.com/gpu': i < 12 ? '1' : '0' },
      allocatable: { cpu: '15500m', memory: '62Gi', pods: '110', 'nvidia.com/gpu': i < 12 ? '1' : '0' },
      addresses: [{ type: 'InternalIP', address: '10.10.0.' + (i + 3) }],
      nodeInfo: {
        kubeletVersion: 'v1.32.4',
        osImage: 'Linux',
        containerRuntimeVersion: 'containerd://2.0.3',
      },
    },
    {
      'topology.kubernetes.io/zone': (editorSample ? 'zone-' : 'phx-') + ((i % 3) + 1),
      'node.kubernetes.io/instance-type': i < 12 ? 'gpu-a10' : 'compute-16',
    },
  ),
)
const pods = Array.from({ length: 126 }, (_, i) => {
  const j = i < 10 ? i % 2 : 2 + (i % 10),
    app = apps[j],
    pending = i === 125 || i === 122,
    crash = i === 119,
    ready = !pending && !crash
  const cnt = {
    name: app,
    image: 'registry.local/' + app + ':2.4.1',
    resources: { requests: { cpu: '250m', memory: '512Mi', ...(j < 2 ? { 'nvidia.com/gpu': '1' } : {}) } },
  }
  const labels = { 'app.kubernetes.io/name': app, app }
  return entity(
    'Pod',
    app + '-' + (19281 + i * 13).toString(16) + '-' + String(i + 1).padStart(3, '0'),
    spaces[j],
    { nodeName: pending ? undefined : nodes[i < 10 ? i : 12 + (i % 6)].metadata.name, containers: [cnt] },
    {
      phase: pending ? 'Pending' : 'Running',
      podIP: '10.16.0.' + (i + 2),
      conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }],
      containerStatuses: [
        {
          name: app,
          ready,
          restartCount: crash ? 4 : i % 23 === 0 ? 1 : 0,
          state: ready
            ? { running: { startedAt: ago(600) } }
            : { waiting: { reason: crash ? 'CrashLoopBackOff' : 'ContainerCreating' } },
        },
      ],
    },
    labels,
  )
})
const deployments = apps.map((app, i) => {
  const arr = pods.filter((p) => p.metadata.namespace === spaces[i])
  const readyReplicas = arr.filter((p) => p.status.containerStatuses[0].ready).length
  return entity(
    'Deployment',
    app,
    spaces[i],
    {
      replicas: arr.length,
      selector: { matchLabels: { app } },
      template: { metadata: { labels: { app } }, spec: { containers: arr[0].spec.containers } },
    },
    { readyReplicas, updatedReplicas: arr.length, availableReplicas: readyReplicas, replicas: arr.length },
    { app },
  )
})
const events = [
  'FailedScheduling',
  'BackOff',
  'Scheduled',
  'Pulled',
  'Started',
  'ScalingReplicaSet',
  'Created',
  'SuccessfulCreate',
  'Killing',
  'Started',
].map((reason, i) => {
  const pod = pods[[125, 119, 44, 12, 66, 31, 9, 12, 21, 30][i]]
  return {
    ...entity('Event', reason.toLowerCase() + '-' + i, pod.metadata.namespace!),
    type: i < 2 ? 'Warning' : 'Normal',
    count: i === 1 ? 4 : 1,
    reason,
    involvedObject: {
      kind: 'Pod',
      uid: pod.metadata.uid,
      name: pod.metadata.name,
      namespace: pod.metadata.namespace,
    },
    lastTimestamp: ago([2, 4, 6, 9, 12, 15, 17, 22, 29, 33][i]),
    message: [
      'No eligible node has sufficient CPU for the requested pod.',
      'Back-off restarting container scheduler.',
      'Successfully assigned pod to worker node.',
      'Container image already present on worker.',
      'Started container.',
      'Scaled replica set to the requested size.',
      'Created new container.',
      'Created a replacement pod.',
      'Stopping container for rollout.',
      'Started scheduled workload.',
    ][i],
  }
})
const db: Record<string, any[]> = {
  pods,
  nodes,
  deployments,
  events,
  namespaces: spaces.concat('default').map((ns) => entity('Namespace', ns, '', {}, { phase: 'Active' })),
  services: apps.map((app, i) =>
    entity('Service', app, spaces[i], {
      selector: { app },
      type: 'ClusterIP',
      clusterIP: '10.24.0.' + (i + 2),
      ports: [{ port: 443, targetPort: 8443 }],
    }),
  ),
  replicasets: deployments.map((d) => ({ ...d, kind: 'ReplicaSet' })),
  daemonsets: [
    entity('DaemonSet', 'node-agent', 'monitoring', {}, { desiredNumberScheduled: 18, numberReady: 18 }),
  ],
  statefulsets: [entity('StatefulSet', 'cache', 'cache', { replicas: 3 }, { readyReplicas: 3 })],
  configmaps: [{ ...entity('ConfigMap', 'runtime-settings', 'worker'), data: { LOG_LEVEL: 'info' } }],
  secrets: [{ ...entity('Secret', 'service-tls', 'network'), data: { 'tls.crt': '[REDACTED]' } }],
  jobs: [entity('Job', 'cleanup', 'worker', { completions: 1 }, { succeeded: 1 })],
  cronjobs: [entity('CronJob', 'nightly-cleanup', 'worker', { schedule: '0 3 * * *' })],
  persistentvolumeclaims: [
    entity(
      'PersistentVolumeClaim',
      'cache-data',
      'cache',
      { storageClassName: 'standard', accessModes: ['ReadWriteOnce'] },
      { phase: 'Bound', capacity: { storage: '25Gi' } },
    ),
  ],
  serviceaccounts: spaces.map((ns) => entity('ServiceAccount', 'default', ns)),
  horizontalpodautoscalers: [
    entity(
      'HorizontalPodAutoscaler',
      'session-api',
      'session-api',
      { minReplicas: 3, maxReplicas: 25 },
      { currentReplicas: 12 },
    ),
  ],
}
const aliases: Record<string, string> = {
  po: 'pods',
  pod: 'pods',
  deploy: 'deployments',
  deployment: 'deployments',
  svc: 'services',
  ns: 'namespaces',
  no: 'nodes',
  node: 'nodes',
}
export async function sample(action: string, p: any): Promise<any> {
  const resource = aliases[p.resource] || p.resource
  const items = (db[resource] || []).filter(
    (o) =>
      (!p.namespace || !o.metadata.namespace || o.metadata.namespace === p.namespace) &&
      (!p.selector ||
        p.selector
          .split(',')
          .every((s: string) => o.metadata.labels?.[s.split('=')[0]] === s.split('=')[1])) &&
      (!p.fieldSelector ||
        p.fieldSelector
          .split(',')
          .every((s: string) =>
            s.startsWith('spec.nodeName=')
              ? o.spec?.nodeName === s.slice('spec.nodeName='.length)
              : s.split('=')[1] === o.involvedObject?.[s.split('=')[0].split('.').pop() || 'name'],
          )),
  )
  const obj = items.find((o) => o.metadata.name === p.name)
  if (action === 'nodeAccess') return { canOpen: false }
  if (action === 'nodeLogs') {
    const services: Record<string, string[]> = {
      kubelet: [
        'Node lease renewed',
        'Pod readiness probe succeeded',
        'Volume mount verified',
        'Node status updated',
      ],
      containerd: ['Content store checked', 'Container task started', 'Image already present'],
      'kube-proxy': ['Service endpoints updated', 'Network rules synchronized'],
      crio: ['Pod sandbox ready', 'Container started'],
    }
    const messages = services[p.service] || []
    return {
      text: Array.from(
        { length: Math.min(18, p.tail) },
        (_, i) => ago(18 - i) + ' ' + p.name + ' ' + p.service + ' [sample] ' + messages[i % messages.length],
      ).join('\n'),
    }
  }
  if (action === 'list') return { items }
  if (action === 'get') {
    if (!obj) throw Error('Resource unavailable in this sample.')
    return obj
  }
  if (action === 'describe') return { text: stringify(obj) }
  if (action === 'connect') return { status: 'connected', version: 'v1.32.4' }
  if (action === 'metrics')
    return {
      nodes: nodes.map((n, i) => ({
        metadata: n.metadata,
        usage: { cpu: 4000 + ((i * 1267) % 6400) + 'm', memory: 30 + ((i * 7) % 21) + 'Gi' },
      })),
      pods: pods
        .filter((x) => x.spec.nodeName && (!p.namespace || x.metadata.namespace === p.namespace))
        .map((x, i) => ({
          metadata: x.metadata,
          containers: [
            {
              name: x.spec.containers[0].name,
              usage: { cpu: 34 + (i % 7) * 20 + 'm', memory: 144 + (i % 9) * 40 + 'Mi' },
            },
          ],
        })),
    }
  if (action === 'logs')
    return {
      text: Array.from(
        { length: Math.min(p.tail || 50, 50) },
        (_, i) =>
          (p.timestamps ? ago((50 - i) / 10) + ' ' : '') +
          (p.previous ? '[previous] ' : '') +
          (i % 11
            ? 'INFO  Request completed  status=200  duration=' + (34 + (i % 9)) + 'ms'
            : 'WARN  Upstream latency above target  duration=510ms'),
      ).join('\n'),
    }
  if (action === 'rolloutHistory')
    return {
      text: 'REVISION   CHANGE\n1          Initial rollout\n2          Updated image\n3          Capacity update',
    }
  if (action === 'permissions')
    return {
      text: 'Resources      Verbs\npods           get list watch\nservices       get list watch\npods/log       get',
    }
  if (action === 'canI') {
    const allowed = ['get', 'list', 'watch'].includes(p.verb)
    return { allowed, text: allowed ? 'yes' : 'no' }
  }
  if (action === 'resources')
    return {
      items: Object.entries(db).map(([name, rows]) => ({
        name,
        kind: rows[0]?.kind,
        namespaced: !!rows[0]?.metadata.namespace,
        shortNames: [],
        group: rows[0]?.apiVersion.split('/').length > 1 ? 'apps' : '',
        verbs: ['get', 'list', 'watch'],
      })),
    }
  if (action === 'helm')
    return {
      items: apps
        .slice(0, 5)
        .map((name, i) => ({
          name,
          namespace: spaces[i],
          revision: 3,
          chart: name + '-2.4.1',
          app_version: '2.4.1',
          updated: ago(1000),
          status: 'deployed',
        }))
        .filter((r) => !p.namespace || r.namespace === p.namespace),
    }
  if (action === 'helmHistory')
    return {
      items: [1, 2, 3].map((revision) => ({
        revision,
        chart: p.name + '-2.4.' + revision,
        updated: ago(5000 - revision * 300),
        description: 'Upgrade complete',
        status: revision === 3 ? 'deployed' : 'superseded',
      })),
    }
  if (action === 'helmValues') return { text: 'replicaCount: 5\nimage:\n  tag: 2.4.1' }
  if (action === 'helmCharts')
    return {
      items: [
        {
          name: 'local/worker',
          version: '2.4.1',
          app_version: '2.4.1',
          description: 'Sample background worker',
        },
      ],
    }
  if (action === 'forwards') return { items: [] }
  if (action === 'console') {
    const [verb, kind, name] = p.input
      .trim()
      .replace(/^kubectl +/, '')
      .split(/ +/)
    if (verb === 'get' || verb === 'describe')
      return sample(
        verb === 'get' && !name?.startsWith('-') && name ? 'get' : verb === 'get' ? 'list' : 'describe',
        { resource: kind, name, namespace: p.namespace },
      )
    if (verb === 'logs') return sample('logs', { name: kind })
    if (verb === 'top') return sample('metrics', p)
    throw Error('In the sample, try get pods, get nodes, top nodes or logs POD.')
  }
  throw Error('This operation requires a live cluster. The sample is read-only.')
}
