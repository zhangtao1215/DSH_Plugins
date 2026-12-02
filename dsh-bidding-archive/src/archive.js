/** Archive one notice: raw HTML, text, PDF, screenshot, attachments and metadata. */
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { gotoWithRetry } from './browser.js'
import { getPath } from './api.js'
import { downloadFile, fetchJson, fetchPage, looksBinaryUrl } from './http.js'
import { extractLinks, extractMeta, extractTitle, looksLikeJsShell, stripTags } from './html.js'
import { ensureDir, parseDate, sanitizeName, shortId } from './util.js'
import { pathToFileURL } from 'node:url'

const ATTACHMENT_EXT = /\.(pdf|docx?|xlsx?|zip|rar|7z|ofd|wps|et|txt|jpg|jpeg|png|gif|bmp|tif|tiff)(\?|#|$)/i
const ATTACHMENT_WORDS = /附件|招标文件|采购文件|工程量清单|图纸|清单|文件下载/i
const ATTACHMENT_SKIP = /(移动CA|CA下载|CA证书|客户端|驱动程序|浏览器|插件|工具下载|APP下载|下载中心)/i
const SKIP_EXT = /\.(css|js|ico|svg|woff2?|ttf|eot)(\?|#|$)/i

function attachmentName(link, url) {
  const raw = (link.text || link.title || '').replace(/\s+/g, ' ').trim()
  let name = raw.replace(/^(附件\s*\d*\s*[:：]?\s*)/, '').replace(/^下載$/, '')
  const urlName = (() => {
    try {
      const parsed = new URL(url)
      const base = decodeURIComponent(parsed.pathname.split('/').pop() || '')
      return base || parsed.searchParams.get('filename') || ''
    } catch {
      return ''
    }
  })()
  const ext = (ATTACHMENT_EXT.exec(url) || ATTACHMENT_EXT.exec(raw) || ATTACHMENT_EXT.exec(urlName) || [])[0] || ''
  if (!ext && !name) name = urlName || 'attachment'
  if (!ext && name && ATTACHMENT_EXT.test(name)) return sanitizeName(name)
  if (!/\.[a-z0-9]{2,5}$/i.test(name)) name = `${name || urlName || 'attachment'}${ext.replace(/\?.*$/, '')}`
  return sanitizeName(name || urlName || 'attachment')
}

function isAttachmentLink(link) {
  const href = link.href || ''
  if (!href || SKIP_EXT.test(href)) return false
  const text = `${link.text} ${link.title}`
  if (ATTACHMENT_SKIP.test(text)) return false
  if (looksBinaryUrl(href) && ATTACHMENT_EXT.test(href)) return true
  return ATTACHMENT_WORDS.test(text) && !/^(下载|点击下载)$/.test(text.trim())
}

/** Pick a readable title from the detail page. */
export function pickTitle(html, fallback) {
  const candidates = []
  const patterns = [
    /<h1[^>]*>([\s\S]*?)<\/h1>/i,
    /<h2[^>]*>([\s\S]*?)<\/h2>/i,
    /<div[^>]+class="[^"]*(?:title|bt|article-title|content-title)[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
  ]
  for (const pattern of patterns) {
    const m = pattern.exec(html || '')
    if (m) {
      const text = stripTags(m[1]).replace(/\s+/g, ' ').trim()
      if (text.length >= 4) candidates.push(text)
    }
  }
  const docTitle = extractTitle(html)
  if (docTitle) candidates.push(docTitle.replace(/[-_—|].*$/, '').trim())
  const best = candidates.find((text) => text.length >= 6) || candidates[0] || ''
  return best || fallback || ''
}

/** Publication date from the notice body (发布时间/日期/公告日期). */
export function pickPublishDate(html, fallback) {
  const text = stripTags(html || '')
  const labelled = /(?:发布(?:时间|日期)|公告(?:时间|日期)|日期|时间)\s*[:：]?\s*(20\d{2}[-年/.]\s*\d{1,2}[-月/.]\s*\d{1,2})/.exec(text)
  if (labelled) return parseDate(labelled[1])
  const found = parseDate(text.slice(0, 3000))
  return found || fallback || ''
}

/**
 * @param {object} input
 * @param {object} input.item   list item: {id, region, regionName, platform, title, publishDate, url, listUrl}
 * @param {string} input.outRoot
 * @param {object} input.options
 * @param {import('./browser.js').Browser|undefined} input.browser
 * @param {(message:string)=>void} [input.log]
 */
export async function archiveItem({ item, outRoot, options, browser, log = () => {} }) {
  const dir = path.join(outRoot, item.region, `${item.publishDate || 'unknown-date'}_${item.id}`)
  await ensureDir(path.join(dir, 'attachments'))
  const record = {
    ...item,
    localDir: dir,
    fetchedAt: new Date().toISOString(),
    attachments: 0,
    attachmentBytes: 0,
    status: 'pending',
    viaBrowser: false,
    httpStatus: 0,
    error: '',
  }
  const wantPdf = options.pdf !== false
  const wantShot = options.screenshot === true
  const useBrowser = (options.render === 'js' || item.render === 'js' || wantPdf || wantShot) && Boolean(browser)
  let html = ''
  let text = ''
  let rows = []
  let finalUrl = item.url
  let cookieHeader = ''

  const openInBrowser = async (targetUrl) => {
    const page = await browser.acquirePage()
    {
      await gotoWithRetry(page, targetUrl, {
        timeoutMs: options.navTimeoutMs ?? 30000,
        settleMs: options.settleMs ?? 900,
        waitSelector: options.waitSelector,
      }, options.navAttempts ?? 2)
      const pageHtml = await page.html()
      const pageText = await page.text()
      const anchors = await page.anchorRows()
      const cookies = await page.cookieHeader()
      if (wantPdf) await page.pdf(path.join(dir, 'page.pdf')).catch((error) => { record.pdfError = String(error.message || error) })
      if (wantShot) await page.screenshot(path.join(dir, 'page.png'), true).catch((error) => { record.screenshotError = String(error.message || error) })
      return { html: pageHtml, text: pageText, rows: anchors, finalUrl: targetUrl, cookies }
    }
  }

  try {
    if (item.detailApi && item.detailSpec) {
      const detail = item.detailSpec
      const response = await fetchJson(item.detailApi, { headers: detail.headers, timeoutMs: options.timeoutMs ?? 20000 })
      if (!response.ok || response.json === undefined) throw new Error(`detail API HTTP ${response.status}`)
      await writeFile(path.join(dir, 'page.json'), response.text, 'utf8')
      const value = getPath(response.json, detail.rootPath || 'value') ?? response.json
      const content = detail.contentPath ? String(getPath(value, detail.contentPath) ?? '') : ''
      const apiTitle = detail.titlePath ? String(getPath(value, detail.titlePath) ?? '') : ''
      const apiDate = detail.datePath ? parseDate(getPath(value, detail.datePath) ?? '') : ''
      const officialUrl = detail.urlPath ? String(getPath(value, detail.urlPath) ?? '') : ''
      record.title = apiTitle || record.title
      record.publishDate = apiDate || record.publishDate
      record.officialUrl = officialUrl
      record.apiArchived = true
      record.viaBrowser = false
      record.httpStatus = response.status

      const bodyHtml = content || `<pre>${escapeHtml(JSON.stringify(value, null, 2))}</pre>`
      const page = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${escapeHtml(record.title)}</title>
<style>body{max-width:900px;margin:24px auto;padding:0 18px;font-family:"Noto Serif CJK SC","Source Han Serif SC",serif;line-height:1.75;color:#1f2328}
h1{font-size:22px;line-height:1.5;margin:0 0 10px}.meta{color:#6b7280;font-size:12px;border-bottom:1px solid #e5e7eb;padding-bottom:10px;margin-bottom:18px}
img{max-width:100%}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d9dde3;padding:4px 6px}</style></head>
<body><h1>${escapeHtml(record.title)}</h1>
<div class="meta">发布日期：${escapeHtml(record.publishDate || '未识别')} · 平台：${escapeHtml(record.platform)} · 接口存档</div>
<article>${bodyHtml}</article></body></html>`
      await writeFile(path.join(dir, 'page.html'), page, 'utf8')
      const text = stripTags(content) || JSON.stringify(value, null, 2)
      await writeFile(path.join(dir, 'page.txt'), text, 'utf8')
      record.textLength = text.length
      record.pageBytes = Buffer.byteLength(page)

      const attachments = detail.attachmentsPath ? getPath(value, detail.attachmentsPath) : undefined
      if (options.attachments !== false && Array.isArray(attachments)) {
        for (const [index, attachment] of attachments.slice(0, options.maxAttachments ?? 30).entries()) {
          const url = attachment.filePath || attachment.url
            || (attachment.fileId && detail.fileUrlTemplate ? detail.fileUrlTemplate.split('{fileId}').join(attachment.fileId) : '')
          if (!url) continue
          const absolute = new URL(url, officialUrl || record.url).toString()
          const name = attachmentName({ text: attachment.fileName || attachment.name || '', title: '' }, absolute)
          const dest = path.join(dir, 'attachments', `${String(index + 1).padStart(2, '0')}-${name}`)
          const result = await downloadFile(absolute, dest, {
            maxBytes: (options.maxAttachmentMb ?? 100) * 1024 * 1024,
            referer: officialUrl || record.url,
            timeoutMs: options.downloadTimeoutMs ?? 120000,
          })
          if (result.ok) {
            record.attachments += 1
            record.attachmentBytes += result.bytes
            ;(record.attachmentList ??= []).push({ name: path.basename(dest), url: absolute, bytes: result.bytes })
          } else {
            ;(record.attachmentErrors ??= []).push({ url: absolute, error: result.error })
          }
        }
      }

      if (wantPdf && browser) {
        try {
          const pdfPage = await browser.acquirePage()
          await pdfPage.goto(pathToFileURL(path.join(dir, 'page.html')).href, { timeoutMs: 20000, settleMs: 300 })
          await pdfPage.pdf(path.join(dir, 'page.pdf'))
        } catch (error) {
          record.pdfError = String(error?.message || error)
        }
      }
      if (wantShot) {
        record.screenshotError = 'screenshot is not generated for API-backed notices'
      }
      record.status = 'ok'
      await writeFile(path.join(dir, 'meta.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8')
      return record
    }

    if (useBrowser) {
      const rendered = await openInBrowser(item.url)
      ;({ html, text } = rendered)
      rows = rendered.rows
      cookieHeader = rendered.cookies || ''
      record.viaBrowser = true
      record.httpStatus = 200
    } else {
      const response = await fetchPage(item.url, {
        timeoutMs: options.timeoutMs ?? 20000,
        referer: item.listUrl,
        encoding: options.encoding,
      })
      record.httpStatus = response.status
      record.charset = response.charset
      if (!response.ok) throw new Error(response.error || `HTTP ${response.status}`)
      html = response.text
      finalUrl = response.finalUrl

      if (looksLikeJsShell(html) && browser) {
        log(`  JS-only page, rendering in browser: ${item.url}`)
        const rendered = await openInBrowser(item.url)
        ;({ html, text } = rendered)
        rows = rendered.rows
        cookieHeader = rendered.cookies || ''
        record.viaBrowser = true
      }
    }

    await writeFile(path.join(dir, 'page.html'), html, 'utf8')
    if (!text) text = rows.length ? '' : stripTags(html)
    await writeFile(path.join(dir, 'page.txt'), text || stripTags(html), 'utf8')

    const meta = extractMeta(html)
    record.title = record.title || pickTitle(html, '')
    record.publishDate = record.publishDate || pickPublishDate(html, '')
    record.finalUrl = finalUrl
    record.pageTitle = extractTitle(html)
    record.textLength = (text || '').length
    record.pageBytes = Buffer.byteLength(html || '')

    if (options.attachments !== false) {
      const links = [
        ...rows.map((row) => ({ href: row.href, text: row.text, title: row.title || '', base: finalUrl })),
        ...extractLinks(html, meta.base ? new URL(meta.base, finalUrl).toString() : finalUrl),
      ]
      const candidates = []
      const seen = new Set()
      for (const link of links) {
        const url = resolve(link.href, link.base || finalUrl)
        if (!url || seen.has(url) || !isAttachmentLink({ ...link, href: url })) continue
        seen.add(url)
        candidates.push({ url, link })
      }
      const maxAttachments = options.maxAttachments ?? 30
      for (const [index, candidate] of candidates.slice(0, maxAttachments).entries()) {
        const name = attachmentName(candidate.link, candidate.url)
        const dest = path.join(dir, 'attachments', `${String(index + 1).padStart(2, '0')}-${name}`)
        const result = await downloadFile(candidate.url, dest, {
          maxBytes: (options.maxAttachmentMb ?? 100) * 1024 * 1024,
          referer: finalUrl,
          cookie: cookieHeader,
          timeoutMs: options.downloadTimeoutMs ?? 120000,
        })
        if (result.ok) {
          let finalPath = dest
          // Content-Disposition often carries the real name/extension.
          const suggested = result.dispositionName ? sanitizeName(result.dispositionName) : ''
          if (suggested && /\.[a-z0-9]{2,5}$/i.test(suggested)) {
            const renamed = path.join(dir, 'attachments', `${String(index + 1).padStart(2, '0')}-${suggested}`)
            if (renamed !== dest) {
              const { rename } = await import('node:fs/promises')
              await rename(dest, renamed).catch(() => {})
              finalPath = renamed
            }
          }
          record.attachments += 1
          record.attachmentBytes += result.bytes
          ;(record.attachmentList ??= []).push({
            name: path.basename(finalPath),
            url: candidate.url,
            bytes: result.bytes,
            contentType: result.contentType,
          })
        } else {
          ;(record.attachmentErrors ??= []).push({ url: candidate.url, error: result.error })
        }
      }
    }

    record.status = 'ok'
  } catch (error) {
    record.status = 'error'
    record.error = String(error?.message || error)
    if (!html) {
      await writeFile(path.join(dir, 'page.txt'), `抓取失败：${record.error}\n原文链接：${item.url}\n`, 'utf8')
    }
  }

  await writeFile(path.join(dir, 'meta.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return record
}

function resolve(href, base) {
  if (!href) return ''
  try {
    return new URL(href, base).toString()
  } catch {
    return ''
  }
}


function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
