/** Configured province platforms. Data lives in sites.data.json and is read lazily,
 * so editing the registry takes effect on the next tool call instead of requiring
 * a host restart. */
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dataFile = path.join(here, 'sites.data.json')

const DEFAULTS = {
  render: 'auto',
  encoding: 'utf-8',
  verified: true,
  note: '',
  detailPattern: '',
}

let cache = { mtimeMs: -1, list: [] }

function normalize(raw) {
  return {
    ...DEFAULTS,
    ...raw,
    list: {
      mode: 'none',
      start: 1,
      step: 1,
      ...(raw.list || {}),
      ...(raw.list?.template ? { mode: 'path' } : {}),
      ...(raw.list?.api ? { mode: 'api' } : {}),
    },
  }
}

/** Current site registry, reloaded when sites.data.json changes. */
export function sites() {
  try {
    const { mtimeMs } = statSync(dataFile)
    if (mtimeMs !== cache.mtimeMs) {
      const parsed = JSON.parse(readFileSync(dataFile, 'utf8'))
      cache = { mtimeMs, list: Array.isArray(parsed) ? parsed.map(normalize) : [] }
    }
  } catch {
    /* keep the last good registry */
  }
  return cache.list
}

export function allRegionCodes() {
  return sites().map((site) => site.code)
}

export function siteByCode(code) {
  const needle = String(code || '').trim().toLowerCase()
  return sites().find((site) => site.code.toLowerCase() === needle)
}

// Backwards-compatible names for callers that only need the current snapshot.
export const SITES = new Proxy([], {
  get(target, property, receiver) {
    const list = sites()
    const value = Reflect.get(list, property, list)
    return typeof value === 'function' ? value.bind(list) : value
  },
  ownKeys() {
    return Reflect.ownKeys(sites())
  },
  getOwnPropertyDescriptor(_target, property) {
    return { value: sites()[property], enumerable: true, configurable: true }
  },
})
