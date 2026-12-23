// Local smoke checks. Start the app first and run npm ci to install playwright-core. Chrome must be installed.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const base = process.env.KD_URL || 'http://127.0.0.1:47831'
const dir = process.env.KD_OUT
;(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-background-networking', '--disable-sync', '--disable-default-apps'],
  })
  const p = await browser.newPage({ viewport: { width: 1512, height: 950 }, acceptDownloads: false })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(9000)
  const screenshot = async (name) => {
    if (dir) await p.screenshot({ path: dir + '/' + name + '.png', animations: 'disabled' })
  }
  const button = (name) => p.getByRole('button', { name, exact: true }).first()
  const nav = async (title) =>
    p
      .locator('.sidebar .nav-item')
      .filter({ hasText: new RegExp('^' + title + '$') })
      .first()
      .click()
  const visible = async (sel) => p.locator(sel).first().waitFor()
  try {
    if (dir) await require('./sample-catalog.cjs')(p)
    await p.goto(base)
    await visible('.regions')
    console.log(
      'Fleet rows',
      await p.locator('.fleet-table tbody tr').count(),
      'connected',
      await p.locator('.fleet-table .state.connected').count(),
    )
    console.log('Initial DOM usable at', await p.evaluate(() => Math.round(performance.now())), 'ms')
    if (await p.locator('.region-card').count()) {
      await p.locator('.region-card').first().click()
      await p.locator('.region-card').first().click()
    }
    const fleetNs = p.getByRole('combobox', { name: 'Configured namespace' })
    if ((await fleetNs.locator('option').count()) > 1) {
      const total = await p.locator('.fleet-table tbody tr').count()
      await fleetNs.selectOption({ index: 1 })
      const filtered = await p.locator('.fleet-table tbody tr').count()
      assert(filtered > 0 && filtered <= total)
      await button('Clear filters').click()
      assert.equal(await p.locator('.fleet-table tbody tr').count(), total)
    }
    await button('Explore sample cluster').click()
    await visible('.statgrid')
    await p.getByText('126', { exact: true }).first().waitFor()
    await p.mouse.move(0, 0)
    await p.evaluate(() => document.fonts.ready)
    await screenshot('overview')
    await button('History').click()
    await visible('.trend-chart')
    await button('Snapshot').click()
    await button('Run List pods').click()
    await visible('.terminal pre')
    assert((await p.locator('.terminal').innerText()).includes('passive-liveness'))
    await button('Reference').click()
    await p.getByRole('button', { name: 'Search KubeDeck', exact: true }).click()
    await p.getByPlaceholder('Search clusters and views…').fill('deployments')
    await p.getByPlaceholder('Search clusters and views…').press('Enter')
    await visible('.rb-frame tbody tr')
    assert.equal(await p.locator('h1').innerText(), 'Deployments')
    if (
      !(await p
        .locator('.subnav button')
        .filter({ hasText: /^Pods$/ })
        .count())
    )
      await nav('Workloads')
    await p
      .locator('.subnav button')
      .filter({ hasText: /^Pods$/ })
      .click()
    await visible('.rb-frame tbody tr')
    await screenshot('pods')
    const picker = button('Filter by namespace')
    const search = p.getByPlaceholder('Search namespaces…')
    const selectAll = async () => {
      await picker.click()
      await p.getByRole('option', { name: 'All namespaces', exact: true }).click()
      await p.locator('.rb-scope-link').first().waitFor()
    }
    await picker.click()
    await search.fill('abis')
    await screenshot('namespaces')
    await search.fill('abis-passive')
    await search.press('Enter')
    await p.locator('.rb-count').filter({ hasText: '5 items' }).waitFor()
    assert.equal(await p.locator('.rb-frame tbody tr').count(), 5)
    assert.equal(await p.locator('.rb-scope-link').count(), 0)
    assert((await p.locator('.reference').innerText()).includes('kubectl get pods -n abis-passive'))
    await p.locator('.rb-row-trigger').first().click()
    await visible('.rb-popup')
    await screenshot('pod-actions')
    assert(await p.getByRole('menuitem', { name: 'Evict pod' }).isDisabled())
    await p.getByRole('menuitem', { name: 'View logs' }).click()
    await visible('.rb-terminal')
    await button('Actions').click()
    await visible('.rb-popup')
    await p.keyboard.press('Escape')
    assert(await p.locator('.rb-overlay').isVisible())
    await button('Close details').click()
    await selectAll()
    await button('Filter by namespace abis-model-fd').click()
    await p.locator('.rb-count').filter({ hasText: '5 items' }).waitFor()
    assert.equal((await picker.innerText()).trim(), 'abis-model-fd')
    await nav('Namespaces')
    await button('View pods in abis-passive').click()
    await p.locator('.rb-count').filter({ hasText: '5 items' }).waitFor()
    assert.equal((await picker.innerText()).trim(), 'abis-passive')
    await p.locator('.rb-log-link').first().click()
    await visible('.rb-terminal')
    await button('Close details').click()
    await selectAll()
    await p.getByRole('textbox', { name: 'Search Pods' }).fill('passive-liveness')
    await p.locator('.rb-frame tbody tr').first().filter({ hasText: 'passive-liveness' }).waitFor()
    await p.locator('.rb-frame tbody tr').first().click()
    await visible('.rb-overlay')
    await p.getByRole('tab', { name: 'Logs', exact: true }).click()
    await visible('.rb-terminal')
    assert((await p.locator('.rb-terminal').innerText()).includes('Request completed'))
    await screenshot('inspector')
    await p.keyboard.press('Escape')
    await p.locator('.rb-overlay').waitFor({ state: 'hidden' })
    for (const [title, sel] of [
      ['GPU planner', '.dg-root'],
      ['Health signals', '.dg-root'],
      ['Topology', '.dg-root'],
      ['Logs', '.lx-root'],
      ['Helm', '.tools-root, [class^="tools-"]'],
      ['Compare clusters', '.cmp-root'],
    ]) {
      await nav(title)
      await p.locator('h1').filter({ hasText: title }).waitFor()
      await visible(sel)
      await p.waitForTimeout(250)
      assert.equal(await p.locator('main .empty').filter({ hasText: 'couldn’t be displayed' }).count(), 0)
      if (title === 'Logs') {
        await p.locator('.lx-pod input[type=checkbox]').first().check()
        await button('Start logs').click()
        await p
          .locator('.lx-screen')
          .getByText(/Request completed/)
          .first()
          .waitFor()
        await button('Pause').click()
      }
      console.log(
        title,
        await p.locator('main').evaluate((m) => [m.clientWidth, m.scrollWidth, m.innerText.length]),
      )
      if (['GPU planner', 'Topology', 'Health signals', 'Logs', 'Helm'].includes(title))
        await screenshot(title.split(' ')[0])
    }
    await nav('Overview')
    await button('Toggle color theme').click()
    assert.equal(await p.locator('html').getAttribute('data-palette'), 'lagoon')
    await button('Toggle color theme').click()
    assert.equal(await p.locator('html').getAttribute('data-palette'), 'plum')
    await visible('.statgrid')
    await p.setViewportSize({ width: 1280, height: 790 })
    await screenshot('dark')
    await p.setViewportSize({ width: 390, height: 844 })
    if (await p.locator('.reference').count()) await button('Close reference').click()
    await screenshot('mobile')
    await picker.click()
    await visible('.ns-menu')
    const rect = await p.locator('.ns-menu').boundingBox()
    assert(rect && rect.x >= 0 && rect.x + rect.width <= 390)
    await search.press('Escape')
    console.log(
      'Mobile main dimensions',
      await p.locator('main').evaluate((m) => [m.clientWidth, m.scrollWidth]),
    )
    assert.deepEqual(errors, [])
    console.log('Browser smoke checks passed.')
  } catch (e) {
    await screenshot('failed')
    console.error('Browser failure:', String(e).slice(0, 650), errors)
    process.exitCode = 1
  } finally {
    await browser.close()
  }
})()
