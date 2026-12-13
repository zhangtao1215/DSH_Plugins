/** Crawl orchestrator: list pages -> notices -> archived projects -> tables. */
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { Browser, gotoWithRetry, withBrowserLock } from './browser.js'
import { archiveItem } from './archive.js'
import { fetchApiItems } from './api.js'
import { fetchPage } from './http.js'
import { extractListItems, isAwardNotice, listUrlFor, matchesTopic, rowsFromBrowser } from './list.js'
import { extractLinks, stripTags } from './html.js'
import { absoluteUrl } from './util.js'
import { openIndex, writeCsv, COLUMNS, HEADERS } from './db.js'
import { buildXlsx } from './xlsx.js'
import { ensureDir, localStamp, parseDate, sleep, shortId, fmtBytes } from './util.js'
import { sites, siteByCode, allRegionCodes } from './sites.js'

export const VERSION = '1.4.0'

export function defaultOutDir() {
  return path.join(homedir(), 'bidding-archive')
}

/** Region resolution accepting codes, Chinese names, or 'all'. */
export function resolveSites(regions) {
  const wanted = (regions && regions.length ? regions : ['all']).map((value) => String(value).trim())
  if (wanted.includes('all') || wanted.includes('全国')) return [...sites()]
  const out = []
  for (const value of wanted) {
    const site = siteByCode(value)
    if (site) out.push(site)
    else {
      const byName = sites().find((s) => s.name === value || s.name.includes(value) || value.includes(s.name))
      if (byName) out.push(byName)
    }
  }
  return out
}

async function withBrowser(options, fn) {
  const browser = new Browser({
    executablePath: options.chromePath,
    proxy: options.proxy,
    userAgent: options.userAgent,
    navTimeoutMs: options.navTimeoutMs,
    settleMs: options.settleMs,
  })
  return withBrowserLock(async () => {
    try {
      await browser.start()
      return await fn(browser)
    } finally {
      await browser.close().catch(() => {})
    }
  })
}

/** Find a "中标/结果/成交" channel link in a list page's navigation. */
function discoverAwardUrl(pageData, baseUrl, site) {
  const links = pageData.anchors
    ? pageData.anchors.map((anchor) => ({ href: anchor.href, text: anchor.text }))
    : extractLinks(pageData.html || '', baseUrl)
  const base = new URL(baseUrl)
  for (const link of links) {
    const text = String(link.text || '').replace(/\s+/g, '')
    if (!text || text.length > 24) continue
    if (!/(中标|成交|结果公示|结果公告)/.test(text)) continue
    const abs = absoluteUrl(link.href, baseUrl)
    if (!abs || !/^https?:/i.test(abs)) continue
    let parsed
    try {
      parsed = new URL(abs)
    } catch {
      continue
    }
    if (parsed.host !== base.host) continue
    if (site.detailPattern) {
      try {
        if (new RegExp(site.detailPattern, 'i').test(abs.split('?')[0])) continue
      } catch {
        /* ignore a bad pattern */
      }
    }
    return abs
  }
  return ''
}

/** Poll the rendered page until notice-like anchors appear (SPA lists). */
async function waitForNoticeAnchors(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let anchors = []
  while (Date.now() < deadline) {
    anchors = await page.anchorRows().catch(() => [])
    const noticeCount = anchors.filter((anchor) => anchor.text
      && /(招标|中标|成交|采购|公示|公告)/.test(anchor.text)
      && anchor.text.length > 8).length
    if (noticeCount >= 3) return anchors
    await sleep(500)
  }
  return anchors
}

function expandTimePlaceholders(url, options) {
  if (!url || (!url.includes('{since}') && !url.includes('{until}'))) return url
  const fmt = (date) => date.toISOString().slice(0, 10)
  const until = options.until || fmt(new Date())
  const since = options.since || fmt(new Date(Date.now() - 90 * 86400000))
  return url.replace(/\{since\}/g, since).replace(/\{until\}/g, until)
}

async function fetchListPage(site, url, options, browser, pageIndex = 0) {
  url = expandTimePlaceholders(url, options)
  if (site.list?.api?.url) {
    const items = await fetchApiItems(site, pageIndex, options)
    return { items, anchors: null, status: 200, charset: 'utf-8', viaBrowser: false, viaApi: true }
  }
  if (site.render === 'js' && browser) {
    const page = site.freshPage ? await browser.newPage() : await browser.acquirePage()
    try {
      await gotoWithRetry(page, url, { timeoutMs: options.navTimeoutMs ?? 30000 }, options.navAttempts ?? 2)
      // SPA lists paint their rows after the first load event; wait for a real
      // notice instead of trusting a fixed delay.
      const anchors = await waitForNoticeAnchors(page, options.listWaitMs ?? 9000)
      const html = await page.html()
      return { html, anchors, status: 200, charset: 'utf-8', viaBrowser: true }
    } finally {
      if (site.freshPage) await page.close().catch(() => {})
    }
  }
  const response = await fetchPage(url, {
    timeoutMs: options.timeoutMs ?? 20000,
    referer: site.home,
    encoding: site.encoding,
  })
  return { html: response.text, anchors: null, status: response.status, charset: response.charset, error: response.error }
}


function filterItem(item, options) {
  const keyword = (options.keyword || '').trim()
  if (keyword) {
    const haystack = `${item.title} ${item.publishDate}`
    const words = keyword.split(/\s+/).filter(Boolean)
    if (!words.every((word) => haystack.includes(word))) return false
  }
  if (options.since && item.publishDate && item.publishDate < options.since) return false
  if (options.until && item.publishDate && item.publishDate > options.until) return false
  return true
}

/**
 * Run one crawl.
 * @param {object} options
 * @param {string[]} options.regions
 * @param {string} [options.keyword]
 * @param {string} [options.since] YYYY-MM-DD
 * @param {string} [options.until] YYYY-MM-DD
 * @param {number} [options.pages] list pages per site
 * @param {number} [options.maxItems] total notices to archive
 * @param {string} [options.outDir]
 * @param {boolean} [options.pdf]
 * @param {boolean} [options.attachments]
 * @param {boolean} [options.screenshot]
 * @param {boolean} [options.crawlAll] ignore keyword/date when selecting
 * @param {AbortSignal} [options.signal]
 * @param {(event:object)=>void} [options.onProgress]
 */
export async function crawl(options = {}) {
  const startedAt = new Date()
  const runId = `run-${localStamp(startedAt)}`
  const outDir = path.join(options.outDir || defaultOutDir(), runId)
  const indexDir = path.join(outDir, 'index')
  await ensureDir(indexDir)

  const sites = resolveSites(options.regions)
  const pagesPerSite = Math.max(1, Math.min(Number(options.pages) || 1, 20))
  const maxItems = Math.max(1, Math.min(Number(options.maxItems) || 20, 500))
  const requestDelayMs = Math.max(0, Number(options.requestDelayMs ?? 1200))

  const stats = {
    sites: sites.length, listPages: 0, itemsFound: 0, archived: 0, failed: 0,
    attachments: 0, attachmentBytes: 0, skippedDuplicates: 0,
  }
  const siteReports = []
  const collected = []
  const seen = new Set()

  const report = (event) => {
    try {
      options.onProgress?.(event)
    } catch {
      /* progress must never break a run */
    }
  }

  const browserAvailable = options.pdf !== false || options.screenshot === true || sites.some((site) => site.render === 'js')
  const crawlBody = async (browser) => {
    for (const site of sites) {
      if (options.signal?.aborted) break
      const siteReport = {
        code: site.code, name: site.name, platform: site.platform, listUrl: site.list?.url || '',
        render: site.render || 'auto', found: 0, error: '',
      }
      const siteItems = []
      const siteTrustedAward = site.noticeKind === 'award'
      for (let page = 0; page < pagesPerSite; page += 1) {
        const url = listUrlFor(site, page) || site.list?.url || site.home
        let pageTrustedAward = siteTrustedAward
        if (!url && !site.list?.api) break
        report({ phase: 'list', site: site.name, page: page + 1, url })
        let pageData
        try {
          pageData = await fetchListPage(site, url, options, browser, page)
        } catch (error) {
          siteReport.error = String(error?.message || error)
          break
        }
        stats.listPages += 1
        if (pageData.status && pageData.status >= 400) {
          siteReport.error = `HTTP ${pageData.status}`
          break
        }
        let items = pageData.viaApi
          ? pageData.items
          : pageData.anchors
            ? rowsFromBrowser(pageData.anchors, site, url)
            : extractListItems(pageData.html, site, url)

        if (!items.length && !pageData.viaApi && browser && !pageData.viaBrowser && site.render !== 'static') {
          const retry = await fetchListPage({ ...site, render: 'js' }, url, options, browser)
          if (retry.anchors) {
            items = rowsFromBrowser(retry.anchors, site, url)
            pageData.viaBrowser = true
          }
        }
        if (page === 0 && !siteTrustedAward) {
          const awardUrl = discoverAwardUrl(pageData, url, site)
          if (awardUrl && awardUrl !== url) {
            try {
              const awardData = await fetchListPage(site, awardUrl, options, browser, 0)
              const awardItems = awardData.viaApi
                ? awardData.items
                : awardData.anchors
                  ? rowsFromBrowser(awardData.anchors, site, awardUrl)
                  : extractListItems(awardData.html || '', site, awardUrl)
              if (awardItems.length) {
                items = awardItems
                pageTrustedAward = true
                siteReport.awardChannel = awardUrl
                report({ phase: 'award-channel', site: site.name, url: awardUrl, found: awardItems.length })
              }
            } catch {
              /* keep the original list */
            }
          }
        }

        if (!items.length) {
          if (page === 0 && !siteReport.error) siteReport.error = pageData.error || '列表页未解析出公告（可能需登录/验证码或结构变更）'
          break
        }
        for (const item of items) {
          if (seen.has(item.url)) {
            stats.skippedDuplicates += 1
            continue
          }
          seen.add(item.url)
          const enriched = {
            id: shortId(item.url),
            region: site.code,
            regionName: site.name,
            platform: site.platform,
            title: item.title,
            publishDate: item.publishDate || '',
            url: item.url,
            listUrl: url,
            render: site.list?.api ? 'api' : site.render,
            detailApi: item.detailApi,
            detailSpec: site.detailApi,
          }
          if (!filterItem(enriched, options)) continue
          // The award gate never depends on the topic; topic is checked below.
          if (!isAwardNotice(enriched.title, { fromAwardChannel: pageTrustedAward, topic: 'none' })) continue
          const topic = options.topic ?? 'ct'
          if (topic && topic !== 'none' && !matchesTopic(enriched.title, topic)) {
            if ((options.topicScan ?? 'content') === 'title') continue
            // CT may only appear in the body (e.g. "XX医院医疗设备采购中标公告").
            try {
              const detail = await fetchPage(enriched.url, {
                timeoutMs: options.timeoutMs ?? 20000,
                referer: url,
                encoding: site.encoding,
              })
              const body = stripTags(detail.text || '')
              if (!matchesTopic(body, topic)) continue
              enriched.topicMatch = 'content'
            } catch {
              continue
            }
          }
          siteItems.push(enriched)
          stats.itemsFound += 1
          if (siteItems.length >= maxItems) break
        }
        if (siteItems.length >= maxItems) break
        if (page + 1 < pagesPerSite) await sleep(requestDelayMs)
      }
      siteReport.found = siteItems.length
      if (siteItems.length) collected.push(...siteItems)
      siteReports.push(siteReport)
      report({ phase: 'site-done', site: site.name, found: siteItems.length, error: siteReport.error })
      await sleep(requestDelayMs)
    }
    return collected
  }

  let selected = []
  if (browserAvailable) {
    selected = await withBrowser(
      { ...options, chromePath: options.chromePath },
      (browser) => crawlBody(browser),
    ).catch(async (error) => {
      report({ phase: 'browser-failed', error: String(error?.message || error) })
      return crawlBody(undefined)
    })
  } else {
    selected = await crawlBody(undefined)
  }

  selected = selected.slice(0, maxItems)

  const index = await openIndex(path.join(indexDir, 'archive.db'))
  const records = []
  const browserForItems = options.pdf !== false || options.screenshot === true || selected.some((item) => item.render === 'js')
  const archiveBody = async (browser) => {
    for (const [i, item] of selected.entries()) {
      if (options.signal?.aborted) break
      report({ phase: 'archive', current: i + 1, total: selected.length, title: item.title, region: item.regionName })
      const record = await archiveItem({
        item,
        outRoot: outDir,
        options: { ...options, render: item.render },
        browser,
        log: (message) => report({ phase: 'log', message }),
      })
      records.push(record)
      if (record.status === 'ok') stats.archived += 1
      else stats.failed += 1
      stats.attachments += record.attachments || 0
      stats.attachmentBytes += record.attachmentBytes || 0
      try {
        index.add(record)
      } catch {
        /* index is best-effort */
      }
      report({ phase: 'archived', current: i + 1, total: selected.length, title: record.title, status: record.status })
      await sleep(requestDelayMs)
    }
  }

  if (browserForItems) {
    try {
      await withBrowser(options, archiveBody)
    } catch (error) {
      report({ phase: 'browser-failed-items', error: String(error?.message || error) })
      await archiveBody(undefined)
    }
  } else {
    await archiveBody(undefined)
  }

  // --- tables ---------------------------------------------------------------
  const rows = records.map((record) => ({
    id: record.id,
    region: record.region,
    regionName: record.regionName,
    platform: record.platform,
    title: record.title,
    publishDate: record.publishDate,
    url: record.url,
    localDir: record.localDir,
    attachments: record.attachments,
    attachmentBytes: record.attachmentBytes,
    status: record.status,
    fetchedAt: record.fetchedAt,
  }))
  await writeCsv(path.join(indexDir, 'records.csv'), rows, COLUMNS)
  const xlsxRows = rows.map((row) => COLUMNS.map((column) => row[column] ?? ''))
  await writeFile(path.join(indexDir, 'records.xlsx'), buildXlsx(COLUMNS.map((column) => HEADERS[column] || column), xlsxRows))

  const finishedAt = new Date()
  const manifest = {
    tool: 'dsh-bidding-archive',
    version: VERSION,
    runId,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt - startedAt,
    options: {
      regions: sites.map((site) => site.code),
      keyword: options.keyword || '',
      since: options.since || '',
      until: options.until || '',
      pages: pagesPerSite,
      maxItems,
      pdf: options.pdf !== false,
      attachments: options.attachments !== false,
      screenshot: options.screenshot === true,
    },
    stats,
    sites: siteReports,
    items: records.map((record) => ({
      id: record.id, title: record.title, region: record.regionName,
      publishDate: record.publishDate, url: record.url, localDir: record.localDir,
      attachments: record.attachments, status: record.status, error: record.error || '',
    })),
    outDir,
  }
  await writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  try {
    index.saveRun({
      runId, startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(),
      regions: sites.map((site) => site.code), keyword: options.keyword, outDir, counts: stats,
    })
    index.close()
  } catch {
    /* ignore */
  }

  return {
    runId,
    outDir,
    manifestPath: path.join(outDir, 'manifest.json'),
    stats,
    sites: siteReports,
    items: records.map((record) => ({
      id: record.id, title: record.title, region: record.regionName, publishDate: record.publishDate,
      url: record.url, status: record.status, attachments: record.attachments, localDir: record.localDir,
    })),
    warnings: buildWarnings(siteReports),
  }
}

function buildWarnings(siteReports) {
  const warnings = []
  for (const site of siteReports) {
    if (site.error) warnings.push(`${site.name}：${site.error}`)
    else if (!site.found) warnings.push(`${site.name}：未发现公告（可能需登录/验证码或列表结构变更）`)
  }
  return warnings
}

/** Bound one site's probe so a hung page cannot stall the whole sweep. */
function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout after ${ms}ms (${label})`)), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

/**
 * Probe every configured site's list page without archiving anything.
 * Useful after a site redesign, before a real crawl.
 */
export async function probe(options = {}) {
  const sites = resolveSites(options.regions)
  const results = []
  const probeBody = async (browser) => {
    for (const site of sites) {
      const entry = {
        code: site.code, name: site.name, platform: site.platform,
        listUrl: site.list?.url || '', render: site.render || 'auto', ok: false, items: 0, sample: [], error: '',
      }
      const url = listUrlFor(site, 0)
      try {
        const pageData = await withTimeout(
          fetchListPage(site, url, options, browser, 0),
          options.siteTimeoutMs ?? 60000,
          site.code,
        )
        let items = pageData.viaApi
          ? pageData.items
          : pageData.anchors
            ? rowsFromBrowser(pageData.anchors, site, url)
            : extractListItems(pageData.html, site, url)
        if (!items.length && !pageData.viaApi && browser && !pageData.viaBrowser) {
          const retry = await fetchListPage({ ...site, render: 'js' }, url, options, browser)
          if (retry.anchors) items = rowsFromBrowser(retry.anchors, site, url)
        }
        const awardOnly = (options.scope ?? 'award') === 'award'
        let fromAwardChannel = site.noticeKind === 'award'
        if (awardOnly && !fromAwardChannel) {
          const awardUrl = discoverAwardUrl(pageData, url, site)
          if (awardUrl && awardUrl !== url) {
            try {
              const awardData = await fetchListPage(site, awardUrl, options, browser, 0)
              const awardItems = awardData.viaApi
                ? awardData.items
                : awardData.anchors
                  ? rowsFromBrowser(awardData.anchors, site, awardUrl)
                  : extractListItems(awardData.html || '', site, awardUrl)
              if (awardItems.length) {
                items = awardItems
                fromAwardChannel = true
                entry.awardChannel = awardUrl
              }
            } catch {
              /* keep the original list */
            }
          }
        }
        if (awardOnly) {
          items = items.filter((item) => isAwardNotice(item.title, {
            fromAwardChannel,
            topic: options.topic ?? 'ct',
          }))
        }
        entry.items = items.length
        entry.ok = items.length > 0
        entry.sample = items.slice(0, 3).map((item) => ({ title: item.title.slice(0, 60), url: item.url, date: item.publishDate }))
        if (!items.length) entry.error = pageData.error || `HTTP ${pageData.status}`
      } catch (error) {
        entry.error = String(error?.message || error)
      }
      results.push(entry)
      await sleep(options.requestDelayMs ?? 600)
    }
    return results
  }
  let resultsOut = []
  try {
    resultsOut = await withBrowser(options, probeBody)
  } catch {
    resultsOut = await probeBody(undefined)
  }
  return {
    total: resultsOut.length,
    healthy: resultsOut.filter((entry) => entry.ok).length,
    results: resultsOut,
    note: 'ok=false 表示该站点当前无法自动解析，通常需要登录/验证码、IP 限制或页面结构已变更；可单独重试或调整该站点配置。',
  }
}
