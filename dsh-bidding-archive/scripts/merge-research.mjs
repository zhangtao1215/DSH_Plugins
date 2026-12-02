/**
 * Merge the per-region research files into src/sites.data.json.
 *
 * Usage: node scripts/merge-research.mjs <research-dir>
 * The research JSONs are produced by probing each platform; this script keeps the
 * probed facts and derives pagination/detail patterns, so the shipped registry is
 * reproducible instead of hand-typed.
 */
import { readFile, writeFile, readdir } from 'node:fs/promises'
import path from 'node:path'

const researchDir = process.argv[2] || path.join(process.cwd(), '..', 'research')
const files = (await readdir(researchDir)).filter((name) => /^sites-.*\.json$/.test(name))
const byRegion = new Map()
const manuals = []
for (const file of files) {
  if (file === 'sites-manual.json') {
    const list = JSON.parse(await readFile(path.join(researchDir, file), 'utf8'))
    manuals.push(...list)
    continue
  }
  const text = await readFile(path.join(researchDir, file), 'utf8')
  let list
  try {
    list = JSON.parse(text)
  } catch (error) {
    console.warn(`skip ${file}: ${error.message}`)
    continue
  }
  for (const entry of list) {
    if (!entry?.region) continue
    byRegion.set(entry.code || entry.region, entry)
  }
}
// Manual entries win over probed ones: they carry API wiring a probe cannot infer.
for (const entry of manuals) {
  if (entry?.code) byRegion.set(entry.code, entry)
}

const NON_PAGE_PARAMS = new Set([
  'pagesize', 'pagesize', 'perpage', 'rn', 'cnum', 'catenum', 'channelid',
  'categorynum', 'head_deal_type', 'header_deal_type', 'selectype', 'type',
])

function paginationOf(entry) {
  const raw = String(entry.pagination || '').trim()
  const listUrl = String(entry.listUrl || '')
  if (!raw || raw === 'none') return { mode: 'none' }
  if (listUrl.includes('{page}')) return { mode: 'path', template: listUrl, start: 1 }
  // "pageNo=N", "page=N", "pn=N", "pageIndex=N" describe a query parameter that
  // the site increments; N stands for the page number and starts at 1.
  const placeholder = /([A-Za-z_]+)\s*=\s*N\b/.exec(raw)
  if (placeholder && !NON_PAGE_PARAMS.has(placeholder[1].toLowerCase())) {
    return { mode: 'query', param: placeholder[1], start: 1 }
  }
  if (/_1\.html?$/i.test(listUrl)) {
    return { mode: 'path', template: listUrl.replace(/_1(\.html?)$/i, '_{page}$1'), start: 2 }
  }
  if (/index\.html?$/i.test(listUrl) && /index_\d+/.test(raw)) {
    return { mode: 'path', template: listUrl.replace(/index(\.html?)$/i, 'index_{page}$1'), start: 2 }
  }
  const query = /([?&]([A-Za-z_]+)=)(\d+)/.exec(raw) || /([?&]([A-Za-z_]+)=)(\d+)/.exec(listUrl)
  if (query && !NON_PAGE_PARAMS.has(query[2].toLowerCase())) {
    return { mode: 'query', param: query[2], start: Number(query[3]) + 1 }
  }
  // POST-interface lists keep one URL; the plugin then reads the first page.
  return { mode: 'none', note: raw }
}

function detailPatternOf(entry) {
  const sample = entry.samples?.[0]?.url
  if (!sample) return ''
  try {
    const url = new URL(sample)
    // Match path shape only: query tokens (e.g. Shanghai's cExt) are page-specific.
    const token = '\u0000DIR\u0000'
    const withToken = url.pathname.replace(/\d+/g, token)
    const shape = escapeRegExp(withToken).split(escapeRegExp(token)).join('\\d+')
    return `^https?://${escapeRegExp(url.host)}${shape}$`
  } catch {
    return ''
  }
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const FIXUPS = {
  ccgp: { name: '全国（政采网）' },
  national: { name: '全国（公共资源）' },
}

const sites = []
for (const [region, entry] of [...byRegion].sort((a, b) => String(a[0]).localeCompare(String(b[0])))) {
  const blocked = entry.render === 'blocked'
  const code = entry.code || String(region).toLowerCase()
  if (entry.manual === true) {
    sites.push({
      code,
      name: entry.region || code,
      platform: entry.platform || '',
      home: entry.home || '',
      list: entry.list || { url: entry.listUrl || '' },
      encoding: entry.encoding || 'utf-8',
      render: entry.render || 'api',
      detailPattern: entry.detailPattern || '',
      detailApi: entry.detailApi,
      verified: entry.verified !== false,
      note: entry.note || '',
      probe: { httpStatus: null, bytes: null, samples: 0 },
    })
    continue
  }
  const fixup = FIXUPS[code] || {}
  sites.push({
    code,
    name: fixup.name || entry.region || entry.name || code,
    platform: entry.platform || '',
    home: entry.home || '',
    list: { url: entry.listUrl || entry.home || '', ...paginationOf(entry) },
    encoding: entry.encoding || 'utf-8',
    render: blocked ? 'auto' : (entry.render === 'js' ? 'js' : entry.render === 'static' ? 'static' : 'auto'),
    detailPattern: detailPatternOf(entry),
    verified: entry.verified !== false && entry.unverified !== true && !blocked,
    note: [
      blocked ? `实测不可达：${entry.note || 'blocked'}` : '',
      entry.jsonApi ? `发现 JSON 接口：${entry.jsonApi}` : '',
      entry.note || '',
      entry.pagination && paginationOf(entry).mode === 'none' && !/none/i.test(String(entry.pagination)) ? `分页：${entry.pagination}` : '',
    ].filter(Boolean).join('；'),
    probe: {
      httpStatus: entry.httpStatus ?? null,
      bytes: entry.bytes ?? null,
      samples: entry.samples?.length ?? 0,
      detailStatus: entry.detailStatus ?? '',
    },
  })
}

const out = path.join(process.cwd(), 'src', 'sites.data.json')
await writeFile(out, `${JSON.stringify(sites, null, 2)}\n`, 'utf8')
const ok = sites.filter((site) => site.verified).length
console.log(`wrote ${sites.length} sites (${ok} verified) -> ${out}`)
