import { execSync } from 'node:child_process'
import { Browser } from '../src/browser.js'

const stat = () => {
  const out = execSync("ps -eo rss,args | grep -F 'ms-playwright/chromium-' | grep -v grep || true", { encoding: 'utf8' })
  const rows = out.trim().split('\n').filter(Boolean)
  const rss = rows.reduce((sum, row) => sum + Number(row.trim().split(/\s+/)[0]), 0)
  return { procs: rows.length, rss: Math.round(rss / 1024) }
}
const browser = new Browser({})
await browser.start()
const page = await browser.acquirePage()
const start = stat()
console.log('start', start)
for (let i = 1; i <= 10; i += 1) {
  await page.goto('about:blank', { settleMs: 50 })
  if (i % 5 === 0) console.log(`after ${i} navigations`, stat())
}
const end = stat()
console.log('delta procs', end.procs - start.procs, 'delta rssMB', end.rss - start.rss)
await browser.close()
await new Promise((r) => setTimeout(r, 2000))
console.log('after close', stat())
