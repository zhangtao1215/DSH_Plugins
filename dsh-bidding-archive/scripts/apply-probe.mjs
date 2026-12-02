/** Fold the latest probe results into src/sites.data.json (verified flag + lastProbe). */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const probePath = process.argv[2] || path.join(process.cwd(), 'probe-results.json')
const dataPath = path.join(process.cwd(), 'src', 'sites.data.json')
const probe = JSON.parse(await readFile(probePath, 'utf8'))
const sites = JSON.parse(await readFile(dataPath, 'utf8'))
const byCode = new Map(probe.results.map((entry) => [entry.code, entry]))
const checkedAt = new Date().toISOString().slice(0, 10)
let updated = 0

for (const site of sites) {
  const entry = byCode.get(site.code)
  if (!entry) continue
  site.lastProbe = { ok: entry.ok, items: entry.items, checkedAt }
  site.verified = entry.ok
  if (!entry.ok) {
    site.note = [site.note, `最近探测失败（${checkedAt}）：${entry.error || '未解析出公告'}`]
      .filter(Boolean)
      .join('；')
  }
  updated += 1
}

await writeFile(dataPath, `${JSON.stringify(sites, null, 2)}\n`, 'utf8')
const ok = sites.filter((site) => site.verified).length
console.log(`updated ${updated} sites; ${ok}/${sites.length} verified -> ${dataPath}`)
