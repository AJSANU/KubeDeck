import { execFileSync } from 'node:child_process'
import { readFileSync, lstatSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean)
const required = [
  'ref/oke.yaml',
  'ref/omk.yaml',
  'nodes.json',
  'local/nodes.json',
  'release/KubeDeck.dmg',
  'private/OKE-prod',
  'example-OMK',
  'team.kubeconfig',
  'config_example_fixture',
  'bio_example_fixture',
  '.kube/config',
  '.kubedeck/tunnels.json',
  '.ssh/id_rsa',
  'client.key',
  'test.pem',
  'clusters/cluster-config',
  'data/my-kube-config',
  'local/context',
]
const ignored = new Set(
  execFileSync('git', ['check-ignore', '--no-index', '--stdin', '-z'], {
    encoding: 'utf8',
    input: required.join('\0') + '\0',
  }).split('\0'),
)
const failures = required.filter((x) => !ignored.has(x)).map((x) => 'Missing ignore rule: ' + x)
const tracked = git('ls-files', '--cached', '--others', '--exclude-standard', '-z')
const protectedName =
  /(?:^|\/)(?:ref|refs|clusters|configs|local|\.kube|\.ssh|\.kubedeck)\/|(?:kube[-_]?config|[.-](?:pem|key|pfx|p12|crt)$|(?:^|[-_.\/])(?:oke|omk)(?:$|[-_.]))/i
const payload =
  /^\s*(?:client-(?:certificate|key)-data|certificate-authority-data|current-context|token):\s+\S+|^\s*kind:\s*Config\s*$|^\s*-----BEGIN [^-]*PRIVATE KEY-----/im
for (const p of tracked) {
  if (!existsSync(p)) continue
  const f = lstatSync(p)
  if (!f.isFile() || protectedName.test(p)) {
    failures.push('Review protected path: ' + p)
    continue
  }
  if (f.size > 8e6) {
    failures.push('Review large artifact: ' + p)
    continue
  }
  const data = readFileSync(p)
  if (!data.includes(0) && payload.test(data.toString('utf8')))
    failures.push('Review possible credential or cluster file: ' + p)
}
const forced = git('ls-files', '-ci', '--exclude-standard', '-z')
for (const file of forced) failures.push('Tracked despite ignore rules: ' + file)
if (failures.length) {
  console.error(failures.join('\n'))
  process.exitCode = 1
} else
  console.log(
    'Privacy checks passed. Verified ' +
      required.length +
      ' ignore rules and inspected ' +
      tracked.length +
      ' project files.',
  )
