// Opt-in, read-only UI verification. Supply exact local file basenames. No payloads are printed.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const sources = process.argv.slice(2)
if (!sources.length) throw Error('Supply two or more file basenames for live verification.')
;(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-background-networking', '--disable-sync'],
  })
  const errors = []
  try {
    for (const source of sources) {
      const p = await browser.newPage({ viewport: { width: 1380, height: 860 } })
      p.on('pageerror', (e) => errors.push(e.name))
      p.setDefaultTimeout(50000)
      const answers = []
      p.on('response', async (r) => {
        if (!r.url().endsWith('/api')) return
        try {
          const { action, params } = r.request().postDataJSON()
          const d = await r.json()
          answers.push([action, params.resource || '', r.status(), d.items?.length ?? ''])
        } catch {}
      })
      await p.goto(process.env.KD_URL || 'http://127.0.0.1:47831')
      const row = p.locator('.fleet-table tbody tr').filter({ hasText: source })
      await row.first().waitFor()
      const name = row.locator('.context-name').first()
      await name.click()
      await p.locator('.statgrid').waitFor()
      await p.waitForFunction(() => document.querySelector('.statval strong')?.textContent?.match(/^\d+$/))
      console.log(
        source.includes('omk') ? 'OMK' : 'OKE',
        'overview',
        await p.locator('.statval strong').allTextContents(),
      )
      await p.locator('.bar-chart').waitFor()
      assert(answers.some((x) => x[0] === 'metrics' && x[2] === 200))
      await p.locator('.sidebar .nav-item').filter({ hasText: 'Workloads' }).first().click()
      await p
        .locator('.subnav button')
        .filter({ hasText: /^Pods$/ })
        .click()
      await p.locator('.rb-frame tbody tr').first().waitFor()
      // Narrow an all-namespace list to a namespace already present in the results.
      const picker = p.getByRole('button', { name: 'Filter by namespace', exact: true })
      if (await p.locator('.rb-scope-link').count()) {
        const chip = p.locator('.rb-scope-link').first()
        const label = (await chip.innerText()).trim()
        await chip.click()
        await p.locator('.rb-frame table[aria-busy="false"] tbody tr').first().waitFor()
        assert.equal((await picker.innerText()).trim(), label)
        assert.equal(await p.locator('.rb-scope-link').count(), 0)
      }
      await picker.click()
      await p.locator('.ns-list [aria-selected=true]').waitFor()
      await p.getByPlaceholder('Search namespaces…').press('Escape')
      await p.locator('.rb-row-trigger').first().click()
      assert(await p.getByRole('menuitem', { name: 'Delete', exact: true }).isDisabled())
      await p.getByRole('menuitem', { name: 'View details', exact: true }).click()
      await p.locator('.rb-overlay').waitFor()
      await p.waitForFunction(() => !document.querySelector('.rb-overlay .rb-spin'))
      await p.keyboard.press('Escape')
      await p.locator('.rb-overlay').waitFor({ state: 'hidden' })
      await p.getByRole('button', { name: 'Run Workload replicas', exact: true }).click()
      await p.locator('.terminal pre').first().waitFor()
      assert.equal(await p.locator('.terminal .err').count(), 0)
      console.log('Read operations', JSON.stringify(answers))
      assert(answers.some((x) => x[0] === 'list' && x[1] === 'pods' && x[2] === 200))
      assert(
        !answers.some(
          (x) => !['list', 'catalog', 'connect', 'metrics', 'get', 'console', 'describe'].includes(x[0]),
        ),
      )
      await p.close()
    }
    assert.deepEqual(errors, [])
    console.log('Live UI checks passed')
  } catch (e) {
    console.error(e.name, String(e.message).split('\n')[0].slice(0, 120))
    process.exitCode = 1
  } finally {
    await browser.close()
  }
})()
