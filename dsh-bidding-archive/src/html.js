/** Dependency-free HTML helpers: charset sniffing, link/navigation extraction, text. */

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ',
  middot: '·', hellip: '…', mdash: '—', ndash: '–', ldquo: '“', rdquo: '”',
  lsquo: '‘', rsquo: '’', copy: '©', reg: '®', times: '×', divide: '÷', deg: '°',
}

export function decodeEntities(input) {
  if (!input) return ''
  return String(input).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X'
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10)
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code)
      return whole
    }
    return NAMED_ENTITIES[body] ?? whole
  })
}

/** Detect the document charset from the first chunk of bytes / headers. */
export function sniffCharset(buffer, contentType = '') {
  const head = buffer.subarray(0, 4096).toString('latin1')
  const fromHeader = /charset=([\w-]+)/i.exec(contentType || '')
  if (fromHeader) return fromHeader[1].toLowerCase()
  const fromMeta = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)
  if (fromMeta) return fromMeta[1].toLowerCase()
  return 'utf-8'
}

/** Byte-accurate decoding: gb2312/gbk pages stay readable. */
export function decodeBuffer(buffer, charset) {
  const label = normalizeCharset(charset)
  try {
    return new TextDecoder(label, { fatal: false }).decode(buffer)
  } catch {
    return buffer.toString('utf8')
  }
}

function normalizeCharset(charset) {
  const value = String(charset || 'utf-8').toLowerCase().replace(/["']/g, '')
  if (value === 'gb2312' || value === 'gbk' || value === 'gb18030') return 'gbk'
  if (value === 'utf8') return 'utf-8'
  return value || 'utf-8'
}

/** Crude but robust attribute reader for one tag's attribute string. */
export function readAttributes(tagText) {
  const attrs = {}
  const re = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g
  let m
  while ((m = re.exec(tagText))) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '')
  }
  return attrs
}

/** Remove script/style blocks and tags, then collapse whitespace. */
export function stripTags(html) {
  if (!html) return ''
  return decodeEntities(
    String(html)
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article|td)>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
}

export function extractTitle(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html || '')
  if (m) return decodeEntities(m[1]).replace(/\s+/g, ' ').trim()
  return ''
}

/** Meta description / article source fields commonly present on notice pages. */
export function extractMeta(html) {
  const meta = {}
  const re = /<meta\b[^>]*>/gi
  let m
  while ((m = re.exec(html || ''))) {
    const attrs = readAttributes(m[0])
    const name = (attrs.name || attrs.property || attrs.itemprop || '').toLowerCase()
    if (name && attrs.content) meta[name] = decodeEntities(attrs.content)
  }
  const base = /<base\b[^>]*href\s*=\s*["']?([^"'>\s]+)/i.exec(html || '')
  return { meta, base: base ? base[1] : '' }
}

/**
 * All anchors with their text, resolved later by the caller.
 * @returns {{href: string, text: string, title: string, attrs: Record<string,string>}[]}
 */
export function extractLinks(html, baseUrl = '') {
  const links = []
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let m
  while ((m = re.exec(html || ''))) {
    const attrs = readAttributes(m[1])
    const href = attrs.href || attrs['data-href'] || ''
    if (!href) continue
    const text = decodeEntities(stripTags(m[2])).replace(/\s+/g, ' ').trim()
    links.push({
      href,
      text,
      title: attrs.title || '',
      attrs,
      base: baseUrl,
    })
  }
  return links
}

/**
 * Elements that open a detail page from an inline handler instead of an <a href>.
 * Used by glodon/大汉 CMS list pages such as Shanghai and Xizang:
 *   <li onclick="window.open('/jyxxgcgg/9183540?cExt=...')"><span>标题</span></li>
 * @returns {{href:string, text:string, blockText:string}[]}
 */
export function extractActionLinks(html) {
  const out = []
  const re = /<(li|p|div|tr|dd)\b([^>]*onclick\s*=\s*"([^"]*)"[^>]*)>([\s\S]*?)<\/\1>/gi
  let m
  while ((m = re.exec(html || ''))) {
    const handler = decodeEntities(m[3])
    const href = /(?:window\.open|location\.href\s*=|window\.location\s*=)\s*\(?\s*['"]([^'"]+)['"]/.exec(handler)?.[1]
      || /(?:window\.open|location\.href)\s*=\s*['"]([^'"]+)['"]/.exec(handler)?.[1]
      || ''
    if (!href) continue
    const text = decodeEntities(stripTags(m[4])).replace(/\s+/g, ' ').trim()
    out.push({ href, text, blockText: text })
  }
  return out
}

/** Readable article body: prefer the densest <div> around the title/正文 marker. */
export function extractArticleText(html) {
  if (!html) return ''
  const body = html.replace(/<head\b[\s\S]*?<\/head>/i, ' ')
  const text = stripTags(body)
  return text.replace(/^[\s\S]{0,200}?(正文|公告内容|招标公告)/, (s) => s).trim()
}

/** True when the HTML is a shell that needs JavaScript to show content. */
export function looksLikeJsShell(html) {
  if (!html) return true
  const text = stripTags(html)
  if (text.length < 200) return true
  return /请开启\s*JavaScript|enable\s+JavaScript|正在加载|加载中\.\.\.|location\.href\s*=|window\.location/i.test(html)
    && text.length < 800
}
