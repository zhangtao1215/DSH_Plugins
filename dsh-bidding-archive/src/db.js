/** Local SQLite index (node:sqlite, available in the DSH runtime) + CSV/TSV export. */
import { writeFile } from 'node:fs/promises'

export const COLUMNS = [
  'id', 'region', 'regionName', 'platform', 'title', 'publishDate', 'url',
  'localDir', 'attachments', 'attachmentBytes', 'status', 'fetchedAt',
]

export const HEADERS = {
  id: '编号', region: '地区代码', regionName: '地区', platform: '平台', title: '公告标题',
  publishDate: '发布日期', url: '原文链接', localDir: '本地目录', attachments: '附件数',
  attachmentBytes: '附件字节', status: '状态', fetchedAt: '抓取时间',
}

let sqliteModule
async function sqlite() {
  if (sqliteModule !== undefined) return sqliteModule
  try {
    sqliteModule = await import('node:sqlite')
  } catch {
    sqliteModule = null
  }
  return sqliteModule
}

/** Open (and migrate) the per-run index; returns a light wrapper. */
export async function openIndex(dbPath) {
  const mod = await sqlite()
  if (!mod?.DatabaseSync) {
    return {
      available: false,
      reason: 'node:sqlite is unavailable in this Node runtime',
      add() {},
      close() {},
      count() { return 0 },
    }
  }
  const db = new mod.DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec(`CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY, region TEXT, region_name TEXT, platform TEXT, title TEXT,
    publish_date TEXT, url TEXT UNIQUE, local_dir TEXT, attachments INTEGER,
    attachment_bytes INTEGER, status TEXT, fetched_at TEXT
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS idx_items_region ON items(region)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_items_date ON items(publish_date)')
  db.exec(`CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY, started_at TEXT, finished_at TEXT, regions TEXT,
    keyword TEXT, out_dir TEXT, counts TEXT
  )`)
  const insert = db.prepare(`INSERT OR REPLACE INTO items
    (id, region, region_name, platform, title, publish_date, url, local_dir, attachments, attachment_bytes, status, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  return {
    available: true,
    add(item) {
      insert.run(
        item.id, item.region, item.regionName, item.platform, item.title, item.publishDate,
        item.url, item.localDir, item.attachments, item.attachmentBytes, item.status, item.fetchedAt,
      )
    },
    saveRun(run) {
      db.prepare(`INSERT OR REPLACE INTO runs (run_id, started_at, finished_at, regions, keyword, out_dir, counts)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        run.runId, run.startedAt, run.finishedAt, JSON.stringify(run.regions),
        run.keyword ?? '', run.outDir, JSON.stringify(run.counts ?? {}),
      )
    },
    count() {
      return db.prepare('SELECT COUNT(*) AS n FROM items').get().n
    },
    close() {
      db.close()
    },
  }
}

export function toCsv(rows, columns = COLUMNS) {
  const escape = (value) => {
    const text = value === null || value === undefined ? '' : String(value)
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  const lines = [columns.map((c) => escape(HEADERS[c] || c)).join(',')]
  for (const row of rows) lines.push(columns.map((c) => escape(row[c])).join(','))
  return `\uFEFF${lines.join('\r\n')}`
}

export async function writeCsv(file, rows, columns = COLUMNS) {
  await writeFile(file, toCsv(rows, columns), 'utf8')
}

/** Query a saved run index from another session. */
export async function queryIndex(dbPath, filters = {}) {
  const mod = await sqlite()
  if (!mod?.DatabaseSync) throw new Error('node:sqlite is unavailable in this Node runtime')
  const db = new mod.DatabaseSync(dbPath, { readOnly: true })
  try {
    const clauses = []
    const params = []
    if (filters.keyword) {
      clauses.push('(title LIKE ? OR platform LIKE ?)')
      params.push(`%${filters.keyword}%`, `%${filters.keyword}%`)
    }
    if (filters.region) {
      clauses.push('(region = ? OR region_name LIKE ?)')
      params.push(filters.region, `%${filters.region}%`)
    }
    if (filters.since) {
      clauses.push('publish_date >= ?')
      params.push(filters.since)
    }
    if (filters.until) {
      clauses.push('publish_date <= ?')
      params.push(filters.until)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const limit = Math.min(Math.max(Number(filters.limit) || 50, 1), 500)
    const rows = db.prepare(`SELECT id, region_name AS regionName, platform, title, publish_date AS publishDate,
      url, local_dir AS localDir, attachments, status, fetched_at AS fetchedAt
      FROM items ${where} ORDER BY publish_date DESC, fetched_at DESC LIMIT ${limit}`).all(...params)
    const total = db.prepare(`SELECT COUNT(*) AS n FROM items ${where}`).get(...params).n
    return { total, returned: rows.length, rows }
  } finally {
    db.close()
  }
}
