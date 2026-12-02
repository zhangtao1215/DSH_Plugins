/** Small, dependency-free helpers shared by the crawler modules. */
import { createHash } from 'node:crypto'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function sha1(input) {
  return createHash('sha1').update(String(input)).digest('hex')
}

/** Short stable id used for a directory name. */
export function shortId(input, length = 12) {
  return sha1(input).slice(0, length)
}

export function expandHome(input) {
  if (!input) return input
  if (input === '~') return homedir()
  if (input.startsWith('~/')) return path.join(homedir(), input.slice(2))
  return input
}

/** File-system safe name that keeps Chinese characters readable. */
export function sanitizeName(name, max = 80) {
  const cleaned = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
  const sliced = cleaned.length > max ? cleaned.slice(0, max).trim() : cleaned
  return sliced || 'untitled'
}

export async function ensureDir(dir) {
  await mkdir(dir, { recursive: true })
  return dir
}

export async function isDirectory(dir) {
  try {
    return (await stat(dir)).isDirectory()
  } catch {
    return false
  }
}

export async function isWritableDir(dir) {
  try {
    await mkdir(dir, { recursive: true })
    const probe = path.join(dir, `.write-probe-${process.pid}`)
    await (await import('node:fs/promises')).writeFile(probe, '')
    await rm(probe, { force: true })
    return true
  } catch {
    return false
  }
}

export function fmtBytes(n) {
  const units = ['B', 'KB', 'MB', 'GB']
  let value = Number(n) || 0
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

export function localDateString(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function localStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/** Parse the dates Chinese procurement pages print, returning YYYY-MM-DD or ''. */
export function parseDate(text) {
  if (!text) return ''
  const s = String(text)
  let m = s.match(/(20\d{2})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})/)
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`
  m = s.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/)
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`
  m = s.match(/(\d{2})[-/.](\d{1,2})\s*[-月/.]\s*(\d{1,2})/)
  if (m) {
    const year = Number(m[1]) > 50 ? `19${m[1]}` : `20${m[1]}`
    return `${year}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`
  }
  // Month-day only (common in table rows); assume the current year.
  m = s.match(/(?:^|\s)(\d{1,2})[-/月](\d{1,2})日?(?:\s|$)/)
  if (m) {
    const month = Number(m[1])
    const day = Number(m[2])
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${new Date().getFullYear()}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    }
  }
  return ''
}

/** Normalize URLs that are relative, protocol-relative, or entity-escaped. */
export function absoluteUrl(href, base) {
  if (!href) return ''
  let value = String(href).trim().replace(/&amp;/g, '&')
  if (!value || value === '#' || value.startsWith('javascript:') || value.startsWith('mailto:')) return ''
  if (value.startsWith('//')) return `https:${value}`
  try {
    return new URL(value, base || undefined).toString()
  } catch {
    return ''
  }
}

export function textOf(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

/** Keep a bounded, de-duplicated list while preserving order. */
export function uniqueBy(list, keyFn) {
  const seen = new Set()
  const out = []
  for (const item of list) {
    const key = keyFn(item)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

export async function walkFiles(root) {
  const out = []
  async function visit(dir) {
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) await visit(full)
      else if (entry.isFile()) out.push(full)
    }
  }
  await visit(root)
  return out
}
