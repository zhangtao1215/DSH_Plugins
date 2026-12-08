/** Site registry helpers: pagination, list extraction and region lookup. */
import { extractActionLinks, extractLinks, decodeEntities, stripTags } from './html.js'
import { absoluteUrl, parseDate, textOf, uniqueBy } from './util.js'

export const NOTICE_WORDS = /(招标|采购|中标|成交|比选|询价|谈判|磋商|单一来源|结果公告|候选人|资格预审|变更|澄清|废标|流标|公告)/

// Award-related titles. The plugin archives nothing else.
const AWARD_TITLE = /(中标|成交|中选|定标|结果公告|结果公示|候选人|出让结果|竞价结果|成交公示)/
const NON_AWARD_TITLE = /(招标公告|采购公告|招标文件|资格预审|变更公告|澄清|更正|终止公告|废标|流标)/

// Topic presets: `ct` means medical CT (computed tomography) equipment notices.
const TOPIC_PRESETS = {
  ct: /(CT|计算机断层|断层扫描|体层摄影|X射线计算机|X线计算机|电子计算机断层|CT机|CT设备)/i,
}

export function matchesTopic(title, topic) {
  if (!topic || topic === 'none') return true
  const preset = TOPIC_PRESETS[String(topic).toLowerCase()]
  const text = String(title || '')
  if (preset) return preset.test(text)
  return text.toLowerCase().includes(String(topic).toLowerCase())
}

export function isAwardTitle(title) {
  const text = String(title || '')
  return AWARD_TITLE.test(text) && !NON_AWARD_TITLE.test(text)
}

export function isNonAwardTitle(title) {
  return NON_AWARD_TITLE.test(String(title || ''))
}

/**
 * The single gate every notice must pass before it is archived.
 * A dedicated award channel is trusted for the award keyword, but explicit
 * tender/cancel/void titles are still rejected. Any other list is filtered by
 * the title heuristics, so tender notices can never be archived.
 */
export function isAwardNotice(title, { fromAwardChannel = false, topic = 'none' } = {}) {
  if (!matchesTopic(title, topic)) return false
  return fromAwardChannel ? !isNonAwardTitle(title) : isAwardTitle(title)
}

const NAV_WORDS = /^(首页|上一页|下一页|末页|尾页|更多|more|登录|注册|返回|网站地图|联系我们|关于我们|无障碍|简体|繁體|English|设为首页|加入收藏|用户登录|投标人|供应商登录)/i
// Channel/menu labels that contain 采购/招标 but are not notices.
const NAV_EXACT = /^(政府采购|政府集中采购|集中采购|工程建设|交易信息|招标公告|中标公告|采购公告|交易公告|结果公告|土地矿权|国有产权|政府采购网|招标投标|政策法规|办事指南|下载中心|网站首页)$/
const NOTICE_TITLE = /(公告|公示|中标|成交|结果|候选人|答疑|澄清|更正|废标|流标|资格预审|比选|询价|谈判|磋商)/

/** Build the list-page URL for a zero-based page index. */
export function listUrlFor(site, pageIndex) {
  const list = site.list || {}
  if (list.api) {
    const url = list.api.url.replace('{page}', String((list.api.start ?? 1) + pageIndex * (list.api.step ?? 1)))
    return url
  }
  if (list.url && list.url.includes('{page}')) {
    return list.url.replace('{page}', String((list.start ?? 1) + pageIndex * (list.step ?? 1)))
  }
  if (pageIndex === 0) return list.url || site.home
  const mode = list.mode || 'none'
  if (mode === 'path' && list.template) {
    return list.template.replace('{page}', String((list.start ?? 1) + pageIndex * (list.step ?? 1)))
  }
  if (mode === 'query') {
    const url = new URL(list.url || site.home)
    url.searchParams.set(list.param || 'page', String((list.start ?? 1) + pageIndex * (list.step ?? 1)))
    return url.toString()
  }
  return ''
}

function looksLikeNotice(link, site) {
  const text = textOf(link.text)
  if (!text || text.length < 6 || text.length > 260) return false
  if (NAV_WORDS.test(text) || NAV_EXACT.test(text)) return false
  if (/^[\d\s.、]+$/.test(text)) return false
  const pathOnly = link.abs.split('?')[0].split('#')[0]
  if (site.detailPattern) {
    try {
      if (new RegExp(site.detailPattern, 'i').test(pathOnly)) return true
    } catch {
      /* fall through to text heuristics */
    }
  }
  // List/index pages are navigation, not notices.
  if (/\/index\.(html?|jhtml|jspx?|do)$/i.test(pathOnly) || /\/$/.test(pathOnly)) return false
  return NOTICE_TITLE.test(text)
}

/**
 * Extract notice rows from one list page. Dates are searched in the anchor text
 * and in the markup that follows it, which covers the common table layouts.
 */
export function extractListItems(html, site, listUrl) {
  const rows = []
  const base = listUrl
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let match
  while ((match = re.exec(html || ''))) {
    const attrs = {}
    const attrRe = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g
    let a
    while ((a = attrRe.exec(match[1]))) attrs[a[1].toLowerCase()] = decodeEntities(a[3] ?? a[4] ?? a[5] ?? '')
    const href = attrs.href || attrs['data-href'] || attrs['data-url'] || ''
    if (!href) continue
    const abs = absoluteUrl(href, base)
    if (!abs || !/^https?:/i.test(abs)) continue
    const text = textOf(stripTags(decodeEntities(match[2])))
    const title = textOf(attrs.title || '')
    const link = { href, abs, text: text.length >= 4 ? text : title }
    if (!looksLikeNotice(link, site)) continue
    const tail = (html || '').slice(match.index + match[0].length, match.index + match[0].length + 400)
    const publishDate = parseDate(text) || parseDate(title) || parseDate(tail)
    rows.push({
      title: link.text,
      url: abs,
      publishDate,
      listUrl,
    })
  }
  // List pages that navigate from an inline handler (glodon / 大汉 CMS).
  for (const action of extractActionLinks(html)) {
    const abs = absoluteUrl(action.href, base)
    if (!abs || !/^https?:/i.test(abs)) continue
    const link = { href: action.href, abs, text: action.text }
    if (!looksLikeNotice(link, site)) continue
    rows.push({
      title: action.text,
      url: abs,
      publishDate: parseDate(action.blockText) || parseDate(action.text) || '',
      listUrl,
    })
  }
  return uniqueBy(rows, (row) => row.url)
}

/** Extract rows from anchors collected by the browser after JS rendering. */
export function rowsFromBrowser(anchors, site, listUrl) {
  const rows = []
  for (const anchor of anchors) {
    const abs = absoluteUrl(anchor.href, listUrl)
    if (!abs || !/^https?:/i.test(abs)) continue
    const text = textOf(anchor.text)
    if (!looksLikeNotice({ text, abs }, site)) continue
    const publishDate = parseDate(text) || parseDate(anchor.parent || '') || ''
    rows.push({ title: text, url: abs, publishDate, listUrl })
  }
  return uniqueBy(rows, (row) => row.url)
}

export function renderNotice(item, regionName, regionCode, platform) {
  return {
    id: '',
    region: regionCode,
    regionName,
    platform,
    title: item.title,
    publishDate: item.publishDate || '',
    url: item.url,
    listUrl: item.listUrl,
  }
}
