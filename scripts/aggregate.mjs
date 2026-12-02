/**
 * Merge every `<plugin>/index.json` under this repository into the root
 * `index.json`, so one URL can offer the whole catalog while each plugin keeps
 * its own path and version pin.
 *
 *   node scripts/aggregate.mjs
 */
import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirs = (await readdir(root, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory() && !['scripts', 'node_modules', '.git'].includes(entry.name))
  .map((entry) => entry.name)
  .sort()

const categories = {}
const plugins = new Map()
const pluginDirs = {}

for (const dir of dirs) {
  let doc
  try {
    doc = JSON.parse(await readFile(path.join(root, dir, 'index.json'), 'utf8'))
  } catch {
    continue
  }
  if (doc.format !== 1 || !Array.isArray(doc.plugins)) continue
  for (const [id, declaration] of Object.entries(doc.metadata?.categories ?? {})) {
    categories[id] ??= declaration
  }
  for (const plugin of doc.plugins) {
    pluginDirs[plugin.name] = dir
    const existing = plugins.get(plugin.name)
    if (!existing) {
      plugins.set(plugin.name, { ...plugin, versions: [...plugin.versions] })
      continue
    }
    const seen = new Set(existing.versions.map((version) => version.version))
    for (const version of plugin.versions) {
      if (!seen.has(version.version)) existing.versions.push(version)
    }
    existing.versions.sort((a, b) => compare(b.version, a.version))
  }
}

function compare(left, right) {
  const parse = (value) => String(value).split('-')[0].split('.').map(Number)
  const [a, b] = [parse(left), parse(right)]
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0)
  }
  return String(left).localeCompare(String(right))
}

const index = {
  format: 1,
  title: { zh: 'DSH 插件目录', en: 'DSH plugin catalog' },
  description: {
    zh: '自建 DSH 插件索引：每个插件一个路径，根 index.json 汇总全部插件',
    en: 'A self-hosted DSH plugin index: one path per plugin, the root index.json aggregates all of them',
  },
  metadata: { categories },
  plugins: [...plugins.values()].sort((a, b) => a.name.localeCompare(b.name)),
}

await writeFile(path.join(root, 'index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
console.log(`aggregated ${index.plugins.length} plugin(s): ${index.plugins.map((p) => p.name).join(', ')}`)
for (const [name, dir] of Object.entries(pluginDirs)) console.log(`  ${name} -> ${dir}/`)
