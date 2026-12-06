const { existsSync } = require('node:fs')
const { readFile, readdir, writeFile } = require('node:fs/promises')
const { dirname, join, relative, resolve, sep } = require('node:path')
const { build } = require('esbuild')

function packageRoot(input) {
  const path = resolve(__dirname, input)
  const marker = sep + 'node_modules' + sep
  const boundary = path.lastIndexOf(marker)
  if (boundary < 0) return null
  const start = boundary + marker.length
  const parts = path.slice(start).split(sep)
  const length = parts[0].startsWith('@') ? 2 : 1
  return join(path.slice(0, start), ...parts.slice(0, length))
}

async function writeLicenses(inputs, output) {
  const packages = new Map()
  for (const input of Object.keys(inputs)) {
    const root = packageRoot(input)
    if (!root) continue
    const notices = packages.get(root) || new Set()
    const sidecar = resolve(__dirname, input + '.LICENSE.txt')
    if (existsSync(sidecar)) notices.add(sidecar)
    packages.set(root, notices)
  }

  const sections = []
  for (const [root, notices] of packages) {
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (entry.isFile() && /^(licen[cs]e|notice|copying|copyright)(?:[. _-].*)?$/i.test(entry.name)) {
        notices.add(join(root, entry.name))
      }
    }
    for (const path of [...notices].sort()) {
      sections.push(`${manifest.name}@${manifest.version} — ${relative(root, path)}\n\n${await readFile(path, 'utf8')}`)
    }
    if (!notices.size) {
      throw new Error(`Missing bundled license in ${manifest.name}@${manifest.version}`)
    }
  }

  await writeFile(join(output, 'cloudbase-licenses.txt'), sections.sort().join('\n\n'))
}

async function main(output) {
  const result = await build({
    absWorkingDir: __dirname,
    stdin: {
      contents: "import cloudbase from '@cloudbase/js-sdk'; window.cloudbase = cloudbase;",
      resolveDir: __dirname,
      sourcefile: 'cloudbase-browser.js'
    },
    outfile: join(output, 'cloudbase.full.js'),
    bundle: true,
    minify: true,
    platform: 'browser',
    target: 'es2020',
    legalComments: 'linked',
    metafile: true
  })
  await writeLicenses(result.metafile.inputs, output)
}

main(resolve(process.argv[2])).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
