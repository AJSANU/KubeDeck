import { readdirSync, readFileSync, lstatSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'

const target = process.argv[2]
assert(target, 'Pass the empty app web directory')
function ordinary(path) {
  const info = lstatSync(path)
  assert(info.isFile() && info.size < 8 * 1024 * 1024, 'Unexpected file in the web build')
}
assert.deepEqual(readdirSync('public').sort(), ['logo.svg'], 'Review new static files before packaging')
assert.deepEqual(readdirSync('dist/web').sort(), ['assets', 'index.html', 'logo.svg'])
assert(lstatSync('dist/web/assets').isDirectory())
const files = ['index.html', 'logo.svg']
for (const name of readdirSync('dist/web/assets')) {
  assert(
    /^[a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8}\.(?:js|css|woff2)$/.test(name),
    'Unexpected asset name in web build',
  )
  files.push('assets/' + name)
}
for (const file of files) {
  const src = join('dist/web', file)
  ordinary(src)
  if (!file.endsWith('.woff2')) {
    const source = readFileSync(src, 'utf8')
    assert(
      !/\/Users\/[^/\s]+\/|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:client-key-data|certificate-authority-data):\s+[A-Za-z0-9+/]{40,}/.test(
        source,
      ),
      'Review potential local data in web build',
    )
  }
  copyFileSync(src, join(target, file))
}
console.log('Packaged', files.length, 'allowlisted frontend files.')
