/** HTTP layer: browser-like headers, GBK decoding, bounded downloads, polite retries. */
import { writeFile } from 'node:fs/promises'
import { decodeBuffer, sniffCharset } from './html.js'
import { sleep } from './util.js'

export const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache',
  'Upgrade-Insecure-Requests': '1',
}

const BINARY_EXT = /\.(pdf|docx?|xlsx?|zip|rar|7z|ofd|wps|txt|jpg|jpeg|png|gif|bmp|tif|tiff|gz)(\?|$)/i

/** RFC 5987 aware Content-Disposition filename. */
export function dispositionName(header) {
  if (!header) return ''
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header)
  if (star) {
    try {
      return decodeURIComponent(star[1])
    } catch {
      return star[1]
    }
  }
  const plain = /filename\s*=\s*("([^"]+)"|([^;]+))/.exec(header)
  const value = plain?.[2] || plain?.[3] || ''
  if (!value) return ''
  try {
    return decodeURIComponent(value.trim())
  } catch {
    return value.trim()
  }
}

export function looksBinaryUrl(url) {
  return BINARY_EXT.test(String(url || ''))
}

async function fetchOnce(url, options) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs)
  try {
    const headers = { ...DEFAULT_HEADERS, ...(options.headers || {}) }
    if (options.referer) headers.Referer = options.referer
    if (options.cookie) headers.Cookie = options.cookie
    const response = await fetch(url, {
      headers,
      redirect: 'follow',
      signal: controller.signal,
    })
    const buffer = Buffer.from(await response.arrayBuffer())
    return { response, buffer }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Fetch one HTML/text page.
 * @returns {Promise<{status:number, ok:boolean, url:string, finalUrl:string, contentType:string,
 *   charset:string, buffer:Buffer, text:string, error?:string}>}
 */
export async function fetchPage(url, options = {}) {
  const settings = {
    timeoutMs: options.timeoutMs ?? 20000,
    retries: options.retries ?? 1,
    referer: options.referer,
    cookie: options.cookie,
    headers: options.headers,
    encoding: options.encoding,
  }
  let lastError = ''
  for (let attempt = 0; attempt <= settings.retries; attempt += 1) {
    try {
      const { response, buffer } = await fetchOnce(url, settings)
      const contentType = response.headers.get('content-type') || ''
      const charset = settings.encoding || sniffCharset(buffer, contentType)
      const text = /(text|json|javascript|xml)/i.test(contentType) || !looksBinaryUrl(url)
        ? decodeBuffer(buffer, charset)
        : ''
      return {
        status: response.status,
        ok: response.ok,
        url,
        finalUrl: response.url || url,
        contentType,
        charset,
        buffer,
        text,
      }
    } catch (error) {
      lastError = error?.name === 'AbortError' ? `timeout after ${settings.timeoutMs}ms` : String(error?.message || error)
      if (attempt < settings.retries) await sleep(800 * (attempt + 1))
    }
  }
  return {
    status: 0,
    ok: false,
    url,
    finalUrl: url,
    contentType: '',
    charset: '',
    buffer: Buffer.alloc(0),
    text: '',
    error: lastError,
  }
}

/** POST/GET JSON against an interface-backed site. */
export async function fetchJson(url, options = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 20000)
  try {
    const headers = { ...DEFAULT_HEADERS, ...(options.headers || {}) }
    const response = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body,
      redirect: 'follow',
      signal: controller.signal,
    })
    const text = await response.text()
    let json
    try {
      json = JSON.parse(text)
    } catch {
      json = undefined
    }
    return { ok: response.ok, status: response.status, text, json }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Download a binary attachment with a hard size cap.
 * @returns {Promise<{ok:boolean, path?:string, bytes?:number, contentType?:string, error?:string}>}
 */
export async function downloadFile(url, destPath, options = {}) {
  const maxBytes = options.maxBytes ?? 100 * 1024 * 1024
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 120000)
  try {
    const headers = { ...DEFAULT_HEADERS, ...(options.headers || {}) }
    if (options.referer) headers.Referer = options.referer
    headers.Accept = '*/*'
    const response = await fetch(url, { headers, redirect: 'follow', signal: controller.signal })
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` }
    const declared = Number(response.headers.get('content-length') || 0)
    if (declared && declared > maxBytes) {
      return { ok: false, error: `attachment too large (${declared} bytes > ${maxBytes})` }
    }
    const chunks = []
    let total = 0
    for await (const chunk of response.body) {
      total += chunk.length
      if (total > maxBytes) {
        controller.abort()
        return { ok: false, error: `attachment exceeded ${maxBytes} bytes` }
      }
      chunks.push(Buffer.from(chunk))
    }
    await writeFile(destPath, Buffer.concat(chunks))
    return {
      ok: true,
      path: destPath,
      bytes: total,
      contentType: response.headers.get('content-type') || '',
      dispositionName: dispositionName(response.headers.get('content-disposition') || ''),
    }
  } catch (error) {
    return { ok: false, error: String(error?.message || error) }
  } finally {
    clearTimeout(timer)
  }
}
