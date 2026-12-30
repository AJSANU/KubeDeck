// Exercise the actual editor build with a synthetic host. Every page request stays in process.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { chromium } = require('playwright-core')
const root = join(__dirname, '../dist/vscode/web')
const base = 'http://editor.invalid'
const out = process.env.KD_OUT
async function run() {
  const b = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--disable-background-networking',
      '--disable-sync',
      '--disable-component-update',
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  })
  const p = await b.newPage({
    viewport: { width: 1450, height: 920 },
    deviceScaleFactor: 1.25,
    serviceWorkers: 'block',
    acceptDownloads: false,
  })
  p.setDefaultTimeout(6500)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const button = (name) => p.getByRole('button', { name, exact: true }).first()
  const tab = (name) => p.getByRole('tab', { name, exact: true }).first()
  const show = async (command, page) =>
    p.evaluate(({ command, page }) => window.postMessage({ type: 'command', command, page }, '*'), {
      command,
      page,
    })
  async function capture(name) {
    await p.mouse.move(0, 0)
    await p.evaluate(() => document.fonts.ready)
    await p.waitForTimeout(250)
    const text = await p.locator('body').innerText()
    assert.doesNotMatch(text, /\/(?:Users|home)\/|[a-z]:\\Users\\|-----BEGIN [^-]*PRIVATE KEY/i)
    assert.equal(await p.locator('.crumb span').first().innerText(), 'Kubernetes')
    assert(!text.includes('couldn’t be displayed'))
    if (out) await p.screenshot({ path: join(out, name + '.png'), animations: 'disabled', caret: 'hide' })
  }
  try {
    await p.addInitScript(() => {
      window.events = []
      window.acquireVsCodeApi = () => ({
        postMessage(m) {
          if (m.type !== 'request') {
            window.events.push(m.type)
            return
          }
          const q = JSON.parse(m.body)
          window.events.push(q.action)
          let result
          if (q.action === 'catalog')
            result = { clusters: [], states: {}, allowWrites: false, scope: 'Kubernetes' }
          else if (q.action === 'pickConfigs') {
            // Cancel once, then import two synthetic contexts to check comparison defaults.
            const contexts = ['east', 'west'].map((id) => ({
              id,
              name: id,
              context: id,
              source: id,
              namespace: id === 'east' ? 'default' : 'tools',
              provider: 'Kubernetes',
              environment: 'test',
              connection: 'direct',
              region: '',
              auth: 'Offline',
            }))
            result =
              window.events.filter((v) => v === 'pickConfigs').length === 1
                ? null
                : { clusters: contexts, states: {}, allowWrites: false, scope: 'Kubernetes', added: 2 }
          } else if (
            q.action === 'saveFile' &&
            q.params.name.endsWith('.yaml') &&
            q.params.text.includes('250m')
          )
            result = true
          else {
            window.events.push('unexpected')
            return
          }
          window.postMessage({ type: 'reply', request: m.request, result }, '*')
        },
      })
    })
    await p.route('**/*', (r) => {
      const url = new URL(r.request().url())
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
      if (url.origin !== base || !/^(index\.html|logo\.svg|assets\/[\w.-]+\.(?:css|js|woff2))$/.test(file)) {
        errors.push('unexpected request')
        return r.abort()
      }
      return r.fulfill({ path: join(root, file) })
    })
    await p.goto(base)
    await button('Explore sample cluster').waitFor()
    assert((await p.locator('.editor-welcome').boundingBox()).width > 600)
    await capture('welcome')
    await button('Add local kubeconfig').click()
    await p.waitForFunction(() => window.events.includes('pickConfigs'))
    await show('sample')
    await p.waitForFunction(() => window.events.includes('sampleReady'))
    await p.getByText('126', { exact: true }).first().waitFor()
    await capture('overview')
    await button('Appearance').click()
    await button('Ocean').click()
    await button('Increase Font size').click()
    await capture('appearance')
    await button('Reset appearance').click()
    await button('Done').click()
    await show('navigate', 'pods')
    await p.locator('.rb-frame tbody tr').first().waitFor()
    const status = p.getByLabel('Filter by status', { exact: true })
    await status.selectOption('ContainerCreating')
    await button('Filter by namespace').click()
    await p.getByRole('option', { name: 'monitoring', exact: true }).first().click()
    const rows = p.locator('.rb-frame tbody tr')
    await rows.first().filter({ hasText: 'metrics-agent-51aa-126' }).waitFor()
    assert.equal(await rows.count(), 1)
    await rows.first().click()
    await tab('Events').click()
    await p
      .getByText(/No eligible node/)
      .first()
      .waitFor()
    await tab('YAML').click()
    await p.waitForFunction(() => document.querySelector('.rb-yaml')?.value.includes('250m'))
    await button('Download YAML').click()
    await p.waitForFunction(() => window.events.includes('saveFile'))
    await button('Close details').click()
    await button('Run List pods').click()
    await p.locator('.terminal pre').filter({ hasText: 'metrics-agent' }).waitFor()
    await button('Close reference').click()
    await button('Filter by namespace').click()
    await p.getByRole('option', { name: 'All namespaces', exact: true }).first().click()
    await status.selectOption('CrashLoopBackOff')
    await p.locator('.rb-row-trigger').first().click()
    assert(await p.getByRole('menuitem', { name: 'Evict pod' }).isDisabled())
    await capture('pod-actions')
    await p.getByRole('menuitem', { name: 'View logs' }).click()
    await p.getByLabel('Previous', { exact: true }).check()
    await p.locator('.rb-terminal').filter({ hasText: '[previous]' }).waitFor()
    await button('Close details').click()
    await show('navigate', 'nodes')
    await p.locator('.rb-log-link').first().click()
    await p.getByLabel('Node log service').selectOption('containerd')
    await p.getByLabel('Filter node logs').fill('image')
    await p.getByLabel('Node log output').filter({ hasText: 'Image already present' }).waitFor()
    await capture('node-logs')
    await tab('Pods').click()
    await p.locator('.np-list button[title="Container logs"]').first().click()
    await p.locator('.np-pod-logs .rb-terminal').filter({ hasText: 'Request completed' }).waitFor()
    await button('Close details').click()
    for (const [page, sel] of [
      ['capacity', '.dg-projection'],
      ['signals', '.dg-choice'],
      ['topology', '.dg-map'],
      ['helm', '.tools-root, [class^=tools-]'],
      ['logs', '.lx-pods'],
      ['compare', '.cmp-root'],
    ]) {
      await show('navigate', page)
      await p.locator(sel).first().waitFor()
      await capture(page)
    }
    await show('pick')
    await p.locator('.fleet-table tbody tr').first().waitFor()
    await show('navigate', 'compare')
    const inputs = p.locator('.cmp-picker select')
    await inputs.first().selectOption('east')
    await inputs.last().selectOption('west')
    assert.equal(await p.getByLabel('Namespace A', { exact: true }).inputValue(), '')
    assert.equal(await p.getByLabel('Namespace B', { exact: true }).inputValue(), 'tools')
    await show('sample')
    await p.locator('.statgrid').waitFor()
    await p.setViewportSize({ width: 620, height: 760 })
    await p.waitForTimeout(300)
    assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth))
    assert.deepEqual(errors, [])
    const events = await p.evaluate(() => window.events)
    assert(!events.includes('unexpected'))
    console.log(
      'Passed editor sample, native picker and YAML export bridge, filters, pod actions, console, node logs, diagnostics, Helm, comparison, themes and narrow layouts.',
    )
  } catch (e) {
    console.error(e.message.slice(0, 780), errors)
    if (out) await p.screenshot({ path: join(out, 'failure.png') })
    process.exitCode = 1
  } finally {
    await b.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
