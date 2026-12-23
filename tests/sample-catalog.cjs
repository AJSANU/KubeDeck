// Documentation captures must never include the local context inventory, even as a count.
module.exports = async function useSampleCatalog(page) {
  const clusters = ['example-a', 'example-b'].map((name, i) => ({
    name,
    id: name,
    source: name,
    context: name,
    namespace: name,
    provider: i ? 'OMK' : 'OKE',
    connection: 'direct',
    region: 'local',
    environment: 'test',
  }))
  await page.route('**/api', async (route) => {
    if (route.request().postDataJSON()?.action !== 'catalog') return route.abort()
    await route.fulfill({ json: { clusters, states: {}, allowWrites: false, probing: false } })
  })
}
