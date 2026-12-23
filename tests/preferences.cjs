// Browser integration using only the offline sample. Never opens Terminal.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const base = process.env.KD_URL || 'http://127.0.0.1:47831'
const dir = process.env.KD_OUT
;(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-background-networking', '--disable-sync'],
  })
  const p = await browser.newPage({ viewport: { width: 1480, height: 960 }, colorScheme: 'light' })
  p.setDefaultTimeout(7500)
  const failures = []
  p.on('pageerror', (e) => failures.push(e.message))
  const shot = async (name) => {
    if (dir) await p.screenshot({ path: dir + '/' + name + '.png', animations: 'disabled' })
  }
  const button = (name) => p.getByRole('button', { name, exact: true }).first()
  const tab = (name) => p.getByRole('tab', { name, exact: true })
  const pref = (name) => p.getByRole('switch', { name, exact: true })
  const sample = async () => {
    await p.goto(base)
    await button('Explore sample cluster').click()
    await p.locator('.statgrid').waitFor()
  }
  try {
    if (dir) await require('./sample-catalog.cjs')(p)
    await sample()
    assert.equal(await p.locator('html').getAttribute('data-palette'), 'plum')
    assert.equal(await p.locator('html').getAttribute('data-theme'), 'dark')
    await button('Appearance').click()
    const shades = new Set()
    for (const [title, palette] of [
      ['Lagoon', 'lagoon'],
      ['Sand', 'sand'],
      ['High contrast', 'contrast'],
      ['Midnight', 'midnight'],
      ['Plum', 'plum'],
      ['Ocean', 'ocean'],
    ]) {
      await button(title).click()
      assert.equal(await p.locator('html').getAttribute('data-palette'), palette)
      shades.add(await p.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor))
    }
    assert.equal(shades.size, 6)
    await button('Increase Font size').click()
    await button('Increase Logs and code font size').click()
    await p.getByLabel('Interface font').selectOption('system')
    await pref('Compact tables').click()
    await pref('Reduce motion').click()
    await shot('appearance')
    await button('Done').click()
    await sample()
    assert.equal(await p.locator('html').getAttribute('data-palette'), 'ocean')
    assert.equal(await p.locator('html').getAttribute('data-font'), 'system')
    assert.equal(await p.locator('html').getAttribute('data-motion'), 'reduced')
    assert(await p.locator('.shell.dense').count())
    const cssSize = (sel) =>
      p
        .locator(sel)
        .first()
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    assert(Math.abs((await cssSize('html')) - 14) < 0.01)
    assert(Math.abs((await cssSize('.cmd code')) - 13) < 0.01)
    await button('Preferences').click()
    await pref('Follow system').click()
    await p.emulateMedia({ colorScheme: 'dark' })
    await p.locator('html[data-palette="plum"]').waitFor()
    await button('Done').click()
    await shot('plum')
    await button('Nodes').click()
    await p.locator('.rb-node-connect').first().click()
    await p.locator('.np-access .rb-snippet').waitFor()
    assert.equal(await button('Open Terminal').count(), 0)
    await shot('node-connect')
    await tab('Node logs').click()
    const logs = p.getByLabel('Node log output')
    await logs.waitFor()
    assert((await logs.innerText()).includes('kubelet'))
    await p.getByLabel('Node log service').selectOption('containerd')
    await p.getByLabel('Filter node logs').fill('image')
    await logs.filter({ hasText: 'Image already present' }).waitFor()
    await shot('node-logs')
    await tab('Pods').click()
    await p.locator('.np-list button[title="Container logs"]').first().click()
    await p.locator('.np-pod-logs .rb-terminal').filter({ hasText: 'Request completed' }).waitFor()
    await button('← Scheduled pods').click()
    await p.locator('.np-list button').first().click()
    await p.locator('.rb-path').filter({ hasText: 'Pod' }).waitFor()
    await button('Close details').click()
    await button('Preferences').click()
    await button('Workspace').click()
    await p.locator('.ap-workspace').waitFor()
    await p.locator('.ap-tabs').getByText('Appearance').click()
    await p.setViewportSize({ width: 390, height: 844 })
    await p.getByRole('slider', { name: 'Font size', exact: true }).press('End')
    await p.getByRole('slider', { name: 'Logs and code font size' }).press('End')
    await shot('prefs-mobile')
    const [vw, sw] = await p.locator('.ap-body').evaluate((el) => [el.clientWidth, el.scrollWidth])
    assert(sw <= vw)
    await button('Reset appearance').click()
    await button('Done').click()
    assert.equal(await p.locator('html').getAttribute('data-palette'), 'plum')
    assert.equal(await p.locator('html').getAttribute('data-theme'), 'dark')
    assert.deepEqual(failures, [])
    console.log('Appearance, persistence, mobile, node logs, node access setup and pod navigation passed.')
  } catch (e) {
    console.error(String(e).slice(0, 450), failures)
    process.exitCode = 1
  } finally {
    await browser.close()
  }
})()
