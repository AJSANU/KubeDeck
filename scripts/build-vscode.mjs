// Build a local extension directory. VSCE only sees the reviewed runtime files in this directory.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as bundle } from 'esbuild'
import { build as buildUI } from 'vite'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const dest = resolve('dist/vscode')
const requireEditor = createRequire(resolve('vscode/package.json'))
const manifest = JSON.parse(readFileSync('vscode/package.json', 'utf8'))
assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
delete manifest.devDependencies
delete manifest.scripts
const run = (script, ...args) => execFileSync(process.execPath, [script, ...args], { stdio: 'inherit' })

// Only emit production browser assets. No arbitrary public files, environment values or source maps.
const web = await buildUI({
  mode: 'vscode',
  base: './',
  envFile: false,
  envPrefix: [],
  build: { outDir: join(dest, 'web'), copyPublicDir: false, emptyOutDir: true, sourcemap: false },
})
const files = ['extension.cjs', 'THIRD-PARTY-NOTICES.txt']
for (const asset of web.output) {
  assert.match(asset.fileName, /^(?:index\.html|assets\/[\w.-]+-[\w-]{8}\.(?:js|css|woff2))$/)
  files.push('web/' + asset.fileName)
}
assert(files.includes('web/index.html'))
await bundle({
  entryPoints: ['vscode/extension.ts'],
  outfile: join(dest, 'extension.cjs'),
  bundle: true,
  external: ['vscode'],
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  minify: true,
  define: { 'process.env.KUBEDECK_EDITOR': JSON.stringify('true') },
})
for (const [name, source] of Object.entries({
  LICENSE: 'LICENSE',
  'README.md': 'vscode/README.md',
  'icon.png': 'vscode/icon.png',
  'activity.svg': 'vscode/activity.svg',
  'web/logo.svg': 'public/logo.svg',
})) {
  assert(lstatSync(source).isFile(), 'Expected a regular file for ' + name)
  copyFileSync(source, join(dest, name))
  files.push(name)
}
run('scripts/notices.mjs', join(dest, 'THIRD-PARTY-NOTICES.txt'), '--vscode')
manifest.files = files.sort()
writeFileSync(join(dest, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
const allowed = [...files, 'package.json'].sort()
for (const file of allowed) {
  const path = join(dest, file)
  const stat = lstatSync(path)
  assert(stat.isFile() && stat.size > 0 && stat.size < 8 * 1024 * 1024, 'Review asset ' + file)
  if (/\.(?:png|woff2)$/.test(file)) continue
  const source = readFileSync(path, 'utf8')
  assert(
    !/\/(?:Users|home)\/[^/\s]+\/|[A-Z]:\\+Users\\+|-----BEGIN [^-]*PRIVATE KEY-----|(?:client-key-data|client-certificate-data|certificate-authority-data):\s+[\w+/=]{40,}|^\s*(?:current-context|token):\s+\S+/im.test(
      source,
    ),
    'Review possible local data in ' + file,
  )
}
console.log('Built KubeDeck for VS Code in dist/vscode.')
if (process.argv.includes('--package')) {
  // The programmatic packaging API does not log into Marketplace, publish or tag a commit.
  const { createVSIX, listFiles, PackageManager } = requireEditor('@vscode/vsce')
  const actual = await listFiles({ cwd: dest, packageManager: PackageManager.None })
  assert.deepEqual(actual.sort(), allowed, 'Unexpected files in VSIX')
  mkdirSync('release', { recursive: true })
  await createVSIX({
    cwd: dest,
    dependencies: false,
    packagePath: resolve('release', 'KubeDeck-' + manifest.version + '.vsix'),
  })
}
