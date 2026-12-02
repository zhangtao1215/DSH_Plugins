/**
 * Validate index.json with DSH's own market-index parser and print the exact
 * install target the market will use. Requires the running DSH installation.
 *
 *   DSH_INSTALL_DIR=... ELECTRON_RUN_AS_NODE=1 dsh-desktop-next scripts/validate-index.mjs
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const installDir = process.env.DSH_INSTALL_DIR
if (!installDir) throw new Error('DSH_INSTALL_DIR is not set')
const fileArg = process.argv[3]
const indexPath = fileArg ? path.resolve(fileArg) : path.join(root, 'index.json')
const doc = JSON.parse(await readFile(indexPath, 'utf8'))
const indexUrl = process.argv[2] || 'https://raw.githubusercontent.com/zhangtao1215/dsh-bidding-archive/main/index.json'

const modulePath = path.join(installDir, 'node_modules', '@deepseek-ai', 'dsh-plugin-market-index', 'lib', 'index.js')
const { parseMarketIndex, marketInstallTarget } = await import(pathToFileURL(modulePath).href)
const parsed = parseMarketIndex(doc, indexUrl)
for (const plugin of parsed.plugins) {
  console.log(`ok ${plugin.name} [${plugin.versions.map((v) => v.version).join(', ')}] category=${plugin.metadata.category ?? '-'}`)
  const target = marketInstallTarget(plugin.name, plugin.versions[0])
  console.log(`   target: ${target.spec}${target.registry ? ` registry: ${target.registry}` : ''}`)
}
