/** Interface-backed (JSON API) list and detail support for SPA platforms. */
import { fetchJson } from './http.js'
import { parseDate, textOf } from './util.js'

/** Read a dotted path such as `value.list` from a parsed JSON document. */
export function getPath(value, path) {
  if (!path) return value
  let current = value
  for (const part of String(path).split('.')) {
    if (current === null || current === undefined) return undefined
    current = current[part]
  }
  return current
}

function fillTemplate(value, variables) {
  if (typeof value === 'string') {
    return value.replace(/\{(\w+)\}/g, (whole, name) => (name in variables ? String(variables[name]) : whole))
  }
  if (Array.isArray(value)) return value.map((item) => fillTemplate(item, variables))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillTemplate(item, variables)]))
  }
  return value
}

/** One page of notices from a site's list API. */
export async function fetchApiItems(site, pageIndex, options = {}) {
  const api = site.list?.api
  if (!api?.url) return []
  const page = (api.pageStart ?? 1) + pageIndex * (api.step ?? 1)
  const variables = { page, size: api.size ?? 20 }
  const body = api.body === undefined ? undefined : JSON.stringify(fillTemplate(api.body, variables))
  const headers = { ...(api.headers || {}) }
  if (body !== undefined && !Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'application/json'
  }
  const response = await fetchJson(fillTemplate(api.url, variables), {
    method: api.method || (body ? 'POST' : 'GET'),
    headers,
    body,
    timeoutMs: options.timeoutMs ?? 20000,
  })
  if (!response.ok) throw new Error(`API HTTP ${response.status}`)
  let doc = response.json
  if (doc === undefined) throw new Error('API did not return JSON')
  // Some Epoint deployments wrap the payload as an escaped JSON string.
  if (api.decode === 'json-string' && typeof doc?.content === 'string') {
    try {
      doc = JSON.parse(doc.content)
    } catch {
      /* keep the outer document */
    }
  }
  const list = getPath(doc, api.listPath)
  if (!Array.isArray(list)) return []
  const fields = api.fields || {}
  const detailTemplate = api.detailUrl || site.detailApi?.url
  return list.map((row) => {
    const id = fields.id ? String(getPath(row, fields.id) ?? '') : ''
    const rawUrl = fields.url ? getPath(row, fields.url) : ''
    const url = rawUrl
      ? new URL(String(rawUrl), site.home).toString()
      : detailTemplate
        ? detailTemplate.split('{id}').join(encodeURIComponent(id))
        : site.home
    return {
      title: textOf(getPath(row, fields.title) ?? ''),
      url,
      publishDate: parseDate(getPath(row, fields.date) ?? ''),
      listUrl: api.url,
      detailApi: detailTemplate && !rawUrl ? url : undefined,
    }
  }).filter((item) => item.title)
}

/** Detail payload for one interface-backed notice. */
export async function fetchApiDetail(site, document) {
  const detail = site.detailApi
  if (!detail?.url) return undefined
  const response = await fetchJson(document.detailApi || detail.url.split('{id}').join(encodeURIComponent(document.id)), {
    headers: detail.headers,
    timeoutMs: 20000,
  })
  if (!response.ok || response.json === undefined) return undefined
  const root = response.json
  const value = getPath(root, detail.rootPath || 'value') ?? root
  const content = detail.contentPath ? getPath(value, detail.contentPath) : value
  return {
    value,
    content: typeof content === 'string' ? content : '',
    title: detail.titlePath ? textOf(getPath(value, detail.titlePath) ?? '') : '',
    publishDate: parseDate(detail.datePath ? getPath(value, detail.datePath) ?? '' : ''),
    officialUrl: detail.urlPath ? getPath(value, detail.urlPath) ?? '' : '',
    attachments: detail.attachmentsPath ? getPath(value, detail.attachmentsPath) : undefined,
  }
}
