// Run after npm run build. All assets and API responses are fulfilled in-process.
// No running server, kubeconfig, session token, or write-enabled connection is used.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { chromium } = require('playwright-core')
const origin = new URL(process.env.KD_URL || 'http://127.0.0.1:47831').origin
const web = join(__dirname, '../dist/web')
const namespace = 'bio-beta'
const id = 'fake'
const cluster = {
  id,
  name: 'Synthetic',
  context: 'synthetic',
  provider: 'OKE',
  source: 'fixture',
  environment: 'beta',
  region: 'local',
  connection: 'direct',
  namespace: 'default',
}
const podUid = '84b70c60-bb5a-43cd-bbfe-073d73540255'
const object = (kind, name, uid, spec) => ({
  kind,
  apiVersion: kind === 'Deployment' ? 'apps/v1' : kind === 'CronJob' ? 'batch/v1' : 'v1',
  metadata: { name, namespace, uid, creationTimestamp: '2026-01-01T00:00:00Z' },
  spec,
  status: { phase: 'Running', readyReplicas: 2 },
})
const pod = object('Pod', 'worker-0', podUid, { containers: [{ name: 'worker', image: 'worker:v1' }] })
const deployment = object('Deployment', 'worker', 'deploy-1', { replicas: 2 })
const schedule = object('CronJob', 'nightly', 'schedule-1', { schedule: '0 2 * * *' })
const rows = {
  pods: [{ ...pod, metadata: { ...pod.metadata, namespace: 'bio-other', uid: 'different-pod' } }, pod],
  deployments: [deployment],
  cronjobs: [schedule],
  namespaces: [namespace, 'bio-other'].map((name) => ({ kind: 'Namespace', metadata: { name } })),
  nodes: [
    {
      kind: 'Node',
      metadata: { name: 'worker-a', uid: 'current-node' },
      status: { conditions: [{ type: 'Ready', status: 'True' }] },
      spec: {},
    },
  ],
  events: [],
}
const writes = []
let replaced = false
let writable = true
let sshRequests = 0
function api({ id: target, action, params: p }) {
  if (action === 'catalog')
    return {
      clusters: [cluster],
      initial: id,
      allowWrites: writable,
      states: { [id]: { status: 'connected', checked: Date.now() } },
    }
  assert.equal(target, id)
  if (action === 'connect') return { status: 'connected', checked: Date.now() }
  if (action === 'metrics') return { pods: [], nodes: [] }
  if (action === 'list') {
    assert(Object.hasOwn(rows, p.resource), 'Unexpected list ' + p.resource)
    return { items: rows[p.resource].filter((o) => !p.namespace || o.metadata.namespace === p.namespace) }
  }
  if (p.resource === 'nodes') {
    assert.equal(p.name, 'worker-a')
    if (action === 'get') return rows.nodes[0]
    if (action === 'nodeAccess') return { alias: 'test-host', canOpen: writable }
    if (action === 'nodeConnect') {
      assert(writable)
      assert.deepEqual(p, {
        resource: 'nodes',
        name: 'worker-a',
        confirm: 'worker-a',
        uid: 'current-node',
        expectedAlias: 'test-host',
      })
      sshRequests++
      return { text: 'Simulated SSH request' }
    }
    throw Error('Unexpected node operation')
  }
  const obj = rows[p.resource]?.find(
    (o) => o.metadata.name === p.name && o.metadata.namespace === p.namespace,
  )
  assert(obj, 'Action must target a named object in its namespace')
  assert.equal(p.namespace, namespace)
  if (action === 'get') {
    if (replaced && obj === pod) return { ...obj, metadata: { ...obj.metadata, uid: 'replacement' } }
    return obj
  }
  assert(writable, 'Mutation attempted in read-only mode')
  assert.equal(p.confirm, obj.metadata.name)
  writes.push({ action, params: p })
  switch (action) {
    case 'evict':
      assert.equal(p.uid, podUid)
      break
    case 'pauseRollout':
    case 'resumeRollout':
      obj.spec.paused = action === 'pauseRollout'
      break
    case 'scale':
      obj.spec.replicas = p.replicas
      break
    case 'suspendSchedule':
    case 'resumeSchedule':
      obj.spec.suspend = action === 'suspendSchedule'
      break
    case 'delete':
      break
    default:
      throw Error('Unexpected API action ' + action)
  }
  return { text: 'Simulated' }
}

;(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-background-networking', '--disable-sync', '--disable-default-apps'],
  })
  const errors = []
  try {
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 940 } })
    page.setDefaultTimeout(6000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      try {
        assert.equal(url.origin, origin)
        if (url.pathname === '/api') {
          assert.equal(req.method(), 'POST')
          return await route.fulfill({ json: api(req.postDataJSON()) })
        }
        assert.equal(req.method(), 'GET')
        assert.match(url.pathname, /^\/(?:logo\.svg|assets\/[\w.-]+)?$/)
        return await route.fulfill({ path: join(web, url.pathname === '/' ? 'index.html' : url.pathname) })
      } catch (error) {
        errors.push(error.message)
        await route.abort()
      }
    })
    const view = async (title) => {
      const sub = page.locator('.subnav').getByRole('button', { name: title, exact: true })
      if (!(await sub.count()))
        await page.locator('.sidebar').getByRole('button', { name: 'Workloads', exact: true }).click()
      await sub.click()
      await page.getByRole('heading', { name: title, exact: true }).waitFor()
      await page.locator('.rb-frame table[aria-busy="false"] tbody tr').first().waitFor()
    }
    const openMenu = async () => {
      const row = page.locator('.rb-frame tbody tr').filter({ hasText: namespace })
      await row.locator('.rb-row-trigger').click()
    }
    const option = (name) => page.getByRole('menuitem', { name, exact: true })
    const overlay = page.locator('.rb-overlay')
    const form = page.locator('.rb-operation')
    const submit = form.locator('button[type=submit]')
    const confirm = form.locator('input[autocomplete=off]')
    const mutate = async (label, operation, resource, obj) => {
      const before = writes.length
      await openMenu()
      await option(label).click()
      await form.waitFor()
      assert((await form.innerText()).includes(namespace))
      if (operation === 'scale') await form.getByRole('spinbutton').fill('3')
      await confirm.fill('wrong-name')
      assert(await submit.isDisabled(), 'A mismatched name must block ' + label)
      assert.equal(writes.length, before)
      await confirm.fill(obj.metadata.name)
      await submit.click()
      await form.waitFor({ state: 'hidden' })
      assert.equal(writes.length, before + 1)
      const { action, params } = writes.at(-1)
      assert.equal(action, operation)
      assert.equal(params.resource, resource)
      assert.equal(params.namespace, namespace)
      assert.equal(params.name, obj.metadata.name)
      if (action === 'scale') assert.equal(params.replicas, 3)
      if (await overlay.isVisible()) await page.getByRole('button', { name: 'Close details' }).click()
      await overlay.waitFor({ state: 'hidden' })
      await page.locator('.rb-frame table[aria-busy="false"]').waitFor()
    }

    await page.goto(origin)
    await page.locator('.statgrid').waitFor()
    await page.locator('.sidebar').getByRole('button', { name: 'Nodes', exact: true }).click()
    await page.locator('.rb-node-connect').first().click()
    const launch = page.getByRole('button', { name: 'Open Terminal' })
    await launch.waitFor()
    await page.getByLabel('Confirm node name').fill('wrong-node')
    assert(await launch.isDisabled())
    assert.equal(sshRequests, 0)
    await page.getByLabel('Confirm node name').fill('worker-a')
    await launch.click()
    await page.getByText('Simulated SSH request', { exact: true }).waitFor()
    assert.equal(sshRequests, 1)
    await page.getByRole('button', { name: 'Close details' }).click()
    await view('Pods')
    await mutate('Evict pod', 'evict', 'pods', pod)
    await mutate('Delete', 'delete', 'pods', pod)
    await view('Deployments')
    await mutate('Pause rollout', 'pauseRollout', 'deployments', deployment)
    await mutate('Resume rollout', 'resumeRollout', 'deployments', deployment)
    await mutate('Scale replicas', 'scale', 'deployments', deployment)
    await view('CronJobs')
    await mutate('Suspend schedule', 'suspendSchedule', 'cronjobs', schedule)
    await mutate('Resume schedule', 'resumeSchedule', 'cronjobs', schedule)

    replaced = true
    await view('Pods')
    await openMenu()
    await option('Evict pod').click()
    await overlay.getByText(/object was replaced/i).waitFor()
    if (await form.isVisible()) {
      await confirm.fill(pod.metadata.name)
      assert(await submit.isDisabled())
    }
    assert.equal(writes.length, 7)
    replaced = false
    writable = false
    await page.reload()
    await page.locator('.statgrid').waitFor()
    await view('Pods')
    await openMenu()
    await page.getByRole('menuitem').first().waitFor()
    for (const name of ['Evict pod', 'Delete']) {
      const item = option(name)
      assert(!(await item.count()) || (await item.isDisabled()), name + ' was enabled in read-only mode')
    }
    assert.equal(writes.length, 7)
    await page.keyboard.press('Escape')
    cluster.provider = 'OMK'
    cluster.namespace = 'bio-other'
    await page.reload()
    await page.locator('.statgrid').waitFor()
    await view('Pods')
    const picker = page.getByRole('button', { name: 'Filter by namespace', exact: true })
    assert.equal((await picker.innerText()).trim(), 'bio-other')
    await picker.click()
    assert.equal(await page.getByRole('option', { name: 'All namespaces' }).count(), 0)
    const input = page.getByPlaceholder('Search namespaces…')
    await input.fill('bad/ns')
    await input.press('Enter')
    assert(await input.isVisible())
    await input.fill(namespace)
    await input.press('Enter')
    await page.locator('.rb-frame table[aria-busy="false"] tbody tr').first().waitFor()
    assert.equal((await picker.innerText()).trim(), namespace)
    assert.equal(await page.locator('.rb-frame tbody tr').count(), 1)
    await page.locator('.rb-name').first().click()
    await page.locator('.rb-path').filter({ hasText: namespace }).waitFor()
    assert.equal(writes.length, 7)
    assert.equal(sshRequests, 1)
    assert.deepEqual(errors, [])
    console.log(
      'Offline resource action checks passed. Seven simulated changes, simulated SSH, stale pod and read-only checks.',
    )
  } catch (error) {
    console.error(error.message, errors)
    process.exitCode = 1
  } finally {
    await browser.close()
  }
})()
