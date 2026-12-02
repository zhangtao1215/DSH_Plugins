import { execSync } from 'node:child_process'
import { Browser } from '../src/browser.js'

const mode = process.argv[2] || 'baseline'
const stat = () => {
  const out = execSync("ps -eo rss,args | grep -F 'ms-playwright/chromium-' | grep -v grep || true", { encoding: 'utf8' })
  const rows = out.trim().split('\n').filter(Boolean)
  const rss = rows.reduce((sum, row) => sum + Number(row.trim().split(/\s+/)[0]), 0)
  return { procs: rows.length, rss: Math.round(rss / 1024) }
}
const flags = mode === 'limit'
  ? ['--renderer-process-limit=1', '--disable-features=SpareRendererForSitePerProcess,IsolateOrigins,site-per-process']
  : []
const browser = new Browser({ extraArgs: flags })
await browser.start()
const start = stat()
console.log(mode, 'start', start)
for (let i = 1; i <= 8; i += 1) {
  const page = await browser.newPage()
  await page.goto('about:blank')
  if (mode === 'detach') {
    await browser.cdp.send('Target.detachFromTarget', { sessionId: page.sessionId }).catch(() => {})
    page.closed = true
  }
  await page.close()
  if (i % 4 === 0) console.log(mode, `after ${i}`, stat())
}
const end = stat()
console.log(mode, 'delta procs', end.procs - start.procs, 'delta rssMB', end.rss - start.rss)
await browser.close()
