/**
 * Headless Chromium driven directly over the Chrome DevTools Protocol.
 * No playwright/puppeteer dependency: the plugin stays dependency-free, and any
 * locally installed Chrome/Chromium (including DSH's own Playwright cache) works.
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { sleep } from './util.js'

const CANDIDATE_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/opt/google/chrome/chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
]

/** Locate a Chromium-based browser, including Playwright's downloaded builds. */
export function findChrome(configured) {
  const explicit = configured || process.env.DSH_BIDDING_CHROME
  if (explicit && existsSync(explicit)) return explicit
  for (const candidate of CANDIDATE_PATHS) if (existsSync(candidate)) return candidate

  const cacheRoots = [
    path.join(homedir(), '.cache', 'ms-playwright'),
    '/root/.cache/ms-playwright',
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright'),
    path.join(homedir(), 'Library', 'Caches', 'ms-playwright'),
  ]
  for (const root of cacheRoots) {
    if (!root || !existsSync(root)) continue
    try {
      const dirs = readdirSync(root).filter((name) => name.startsWith('chromium-'))
      for (const dir of dirs.sort().reverse()) {
        for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-win/chrome.exe']) {
          const full = path.join(root, dir, rel)
          if (existsSync(full)) return full
        }
      }
    } catch {
      /* keep looking */
    }
  }
  return ''
}

/** Government platforms are flaky; retry navigation before declaring a page dead. */
export async function gotoWithRetry(page, url, options = {}, attempts = 3) {
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await page.goto(url, options)
      return
    } catch (error) {
      lastError = error
      if (attempt < attempts) await sleep(1200 * attempt)
    }
  }
  throw lastError
}

// Only one Chromium may run inside this plugin at a time: each instance costs
// ~1.2-1.5 GB RSS (12-15 processes), and concurrent crawls used to stack them.
let browserQueue = Promise.resolve()

export function withBrowserLock(operation) {
  const run = browserQueue.then(operation, operation)
  browserQueue = run.then(() => undefined, () => undefined)
  return run
}

class CdpConnection {
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    socket.addEventListener('message', (event) => this.#onMessage(event.data))
    socket.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('CDP connection closed'))
      this.pending.clear()
    })
  }

  #onMessage(raw) {
    let message
    try {
      message = JSON.parse(typeof raw === 'string' ? raw : raw.toString())
    } catch {
      return
    }
    if (message.id !== undefined) {
      const entry = this.pending.get(message.id)
      if (!entry) return
      this.pending.delete(message.id)
      if (message.error) entry.reject(new Error(`${message.error.message} (${message.error.code})`))
      else entry.resolve(message.result)
      return
    }
    if (message.method) {
      const key = `${message.sessionId || ''}:${message.method}`
      const bucket = this.listeners.get(key)
      if (bucket) for (const resolve of bucket) resolve(message.params)
    }
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++
    const payload = { id, method, params }
    if (sessionId) payload.sessionId = sessionId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        this.socket.send(JSON.stringify(payload))
      } catch (error) {
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  on(method, sessionId, handler) {
    const key = `${sessionId || ''}:${method}`
    const bucket = this.listeners.get(key) || new Set()
    bucket.add(handler)
    this.listeners.set(key, bucket)
    return () => bucket.delete(handler)
  }

  once(method, sessionId, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const key = `${sessionId || ''}:${method}`
      const bucket = this.listeners.get(key) || new Set()
      this.listeners.set(key, bucket)
      const timer = setTimeout(() => {
        bucket.delete(handler)
        resolve(null)
      }, timeoutMs)
      const handler = (params) => {
        clearTimeout(timer)
        bucket.delete(handler)
        resolve(params)
      }
      bucket.add(handler)
    })
  }

  close() {
    try {
      this.socket.close()
    } catch {
      /* ignore */
    }
  }
}

async function waitForActivePort(userDataDir, timeoutMs = 20000) {
  const file = path.join(userDataDir, 'DevToolsActivePort')
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const text = await readFile(file, 'utf8').catch(() => '')
      const [port, wsPath] = text.split('\n')
      if (port && wsPath) return { port: Number(port), wsPath: wsPath.trim() }
    }
    await sleep(120)
  }
  throw new Error('Chromium did not open a DevTools port')
}

/** One reusable headless browser session. */
export class Browser {
  constructor(options = {}) {
    this.options = options
    this.proc = undefined
    this.cdp = undefined
    this.userDataDir = path.join(options.tmpRoot || '/tmp', `dsh-bidding-chrome-${process.pid}-${Date.now()}`)
    this.sessions = new Map()
  }

  async start() {
    if (this.cdp) return this
    const executable = findChrome(this.options.executablePath)
    if (!executable) {
      throw new Error(
        'No Chromium-based browser found. Install Chrome/Chromium, or set config.chromePath / DSH_BIDDING_CHROME.',
      )
    }
    await mkdir(this.userDataDir, { recursive: true })
    const headlessMode = this.options.headlessMode ?? 'new'
    const args = [
      ...(headlessMode === 'none' ? [] : [`--headless=${headlessMode}`]),
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-extensions',
      '--disable-sync',
      '--mute-audio',
      '--hide-scrollbars',
      '--window-size=1440,1200',
      '--disable-blink-features=AutomationControlled',
      '--disable-features=SpareRendererForSitePerProcess',
      '--remote-debugging-port=0',
      `--user-data-dir=${this.userDataDir}`,
      'about:blank',
    ]
    if (process.platform !== 'win32') args.unshift('--no-sandbox')
    if (this.options.proxy) {
      args.push(`--proxy-server=${this.options.proxy}`)
    } else {
      // Chromium follows the desktop's system proxy; a stale 127.0.0.1 entry
      // makes every navigation fail with ERR_BLOCKED_BY_CLIENT. Default to direct.
      args.push('--no-proxy-server')
    }
    if (Array.isArray(this.options.extraArgs)) args.push(...this.options.extraArgs)

    this.proc = spawn(executable, args, { stdio: 'ignore' })
    this.proc.on('exit', () => {
      this.cdp?.close()
      this.cdp = undefined
    })
    const { port, wsPath } = await waitForActivePort(this.userDataDir, this.options.launchTimeoutMs ?? 25000)
    const socket = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', () => reject(new Error('CDP WebSocket failed')), { once: true })
    })
    this.cdp = new CdpConnection(socket)
    return this
  }

  /**
   * One long-lived page reused for every list/detail navigation. Creating a new
   * target per notice leaks a renderer process each time (measured ~2 processes
   * and ~150 MB per closed page), which is what filled memory on long runs.
   */
  async acquirePage() {
    if (!this.sharedPage || this.sharedPage.closed) {
      this.sharedPage = await this.newPage()
    }
    return this.sharedPage
  }

  /** Open one isolated page (its own target + flattened session). */
  async newPage() {
    await this.start()
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true })
    await this.cdp.send('Page.enable', {}, sessionId)
    await this.cdp.send('Runtime.enable', {}, sessionId)
    await this.cdp.send('Network.enable', {}, sessionId)
    const userAgent = this.options.userAgent
      || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    await this.cdp.send('Network.setUserAgentOverride', {
      userAgent,
      acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.6',
      platform: 'Win32',
    }, sessionId)
    // Hide the automation flag that some government WAFs probe.
    await this.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: "Object.defineProperty(navigator, 'webdriver', { get: () => undefined });",
    }, sessionId)
    // Auto-accept alert/confirm so one page can be reused across sites.
    const dialogKey = `${sessionId}:Page.javascriptDialogOpening`
    const dialogHandler = () => this.cdp.send('Page.handleJavaScriptDialog', { accept: true }, sessionId).catch(() => {})
    const bucket = this.cdp.listeners.get(dialogKey) || new Set()
    bucket.add(dialogHandler)
    this.cdp.listeners.set(dialogKey, bucket)
    await this.cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440, height: 1200, deviceScaleFactor: 1, mobile: false,
    }, sessionId)
    const page = new Page(this.cdp, sessionId, targetId, this.options)
    this.sessions.set(sessionId, page)
    return page
  }

  async close() {
    this.sharedPage?.close().catch(() => {})
    this.sharedPage = undefined
    for (const page of this.sessions.values()) page.close().catch(() => {})
    this.sessions.clear()
    try {
      await this.cdp?.send('Browser.close')
    } catch {
      /* browser may already be gone */
    }
    this.cdp?.close()
    this.cdp = undefined
    if (this.proc && this.proc.exitCode === null) {
      this.proc.kill('SIGKILL')
    }
    this.proc = undefined
    await rm(this.userDataDir, { recursive: true, force: true }).catch(() => {})
  }
}

class Page {
  constructor(cdp, sessionId, targetId, options) {
    this.cdp = cdp
    this.sessionId = sessionId
    this.targetId = targetId
    this.options = options
    this.closed = false
  }

  async goto(url, options = {}) {
    const timeout = options.timeoutMs ?? this.options.navTimeoutMs ?? 30000
    const loaded = this.cdp.once('Page.loadEventFired', this.sessionId, timeout)
    const result = await this.cdp.send('Page.navigate', { url, frameId: undefined }, this.sessionId).catch((error) => ({ error }))
    if (result?.errorText) throw new Error(`navigation failed: ${result.errorText}`)
    await loaded
    await sleep(options.settleMs ?? this.options.settleMs ?? 900)
    if (options.waitSelector) await this.waitForSelector(options.waitSelector, timeout)
    return this
  }

  async waitForSelector(selector, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const found = await this.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)
      if (found) return true
      await sleep(300)
    }
    return false
  }

  async evaluate(expression, awaitPromise = false) {
    const result = await this.cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
      userGesture: true,
    }, this.sessionId)
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'page evaluation failed')
    return result.result?.value
  }

  async html() {
    return this.evaluate('document.documentElement ? document.documentElement.outerHTML : ""')
  }

  async text() {
    return this.evaluate('document.body ? document.body.innerText : ""')
  }

  async title() {
    return this.evaluate('document.title')
  }

  /** Anchors as seen after scripts ran. */
  async links() {
    const value = await this.evaluate(`JSON.stringify(Array.from(document.querySelectorAll('a[href]')).map(a => ({
      href: a.getAttribute('href') || '',
      text: (a.innerText || a.textContent || '').replace(/\\s+/g, ' ').trim(),
      title: a.getAttribute('title') || '',
      rel: a.getAttribute('rel') || '',
      target: a.getAttribute('target') || ''
    })))`)
    try {
      return JSON.parse(value || '[]')
    } catch {
      return []
    }
  }

  /** Anchors plus their surrounding row text, so list dates survive rendering. */
  async anchorRows() {
    const value = await this.evaluate(`JSON.stringify(Array.from(document.querySelectorAll('a[href], [onclick]')).map(a => {
      const row = a.closest('tr, li, dd, p, .item, .list-item, .ewb-info-li') || a.parentElement || a
      let href = a.href || a.getAttribute('href') || ''
      if (!href) {
        const handler = a.getAttribute('onclick') || ''
        const m = /(?:window\\.open|location\\.href\\s*=)\\s*\\(?\\s*['"]([^'"]+)['"]/.exec(handler)
        href = m ? m[1] : ''
      }
      return {
        href,
        text: (a.innerText || a.textContent || '').replace(/\\s+/g, ' ').trim(),
        title: a.getAttribute('title') || '',
        parent: (row.innerText || '').replace(/\\s+/g, ' ').slice(0, 300)
      }
    }))`)
    try {
      return JSON.parse(value || '[]')
    } catch {
      return []
    }
  }

  /** Cookie header for the current page, reused for attachment downloads. */
  async cookieHeader() {
    try {
      const { cookies } = await this.cdp.send('Storage.getCookies', {}, this.sessionId)
      const now = Date.now() / 1000
      return (cookies || [])
        .filter((cookie) => !cookie.expires || cookie.expires > now)
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join('; ')
    } catch {
      return ''
    }
  }

  async pdf(destPath, options = {}) {
    const result = await this.cdp.send('Page.printToPDF', {
      printBackground: options.printBackground ?? true,
      paperWidth: 8.27,
      paperHeight: 11.69,
      marginTop: 0.4,
      marginBottom: 0.4,
      marginLeft: 0.35,
      marginRight: 0.35,
      preferCSSPageSize: false,
      displayHeaderFooter: true,
      headerTemplate: '<div style="font-size:7px;width:100%;text-align:right;color:#888;padding:0 8px;">原文存档</div>',
      footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#888;">第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页</div>',
      ...options,
    }, this.sessionId)
    await writeFile(destPath, Buffer.from(result.data, 'base64'))
    return destPath
  }

  async screenshot(destPath, fullPage = true) {
    let clip
    if (fullPage) {
      const metrics = await this.cdp.send('Page.getLayoutMetrics', {}, this.sessionId)
      const size = metrics.cssContentSize || metrics.contentSize
      if (size) clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale: 1 }
    }
    const result = await this.cdp.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: fullPage,
      ...(clip ? { clip } : {}),
    }, this.sessionId)
    await writeFile(destPath, Buffer.from(result.data, 'base64'))
    return destPath
  }

  async close() {
    if (this.closed) return
    this.closed = true
    try {
      await this.cdp.send('Target.closeTarget', { targetId: this.targetId })
    } catch {
      /* ignore */
    }
  }
}
