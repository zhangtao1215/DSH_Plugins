import { execSync } from 'node:child_process'
import { Browser } from '../src/browser.js'

const stat = (label) => {
  const out = execSync("ps -eo rss,args | grep -F 'ms-playwright/chromium-' | grep -v grep || true", { encoding: 'utf8' })
  const rows = out.trim().split('\n').filter(Boolean)
  const rss = rows.reduce((sum, row) => sum + Number(row.trim().split(/\s+/)[0]), 0)
  console.log(`${label}: procs=${rows.length} rss=${Math.round(rss / 1024)}MB`)
}
const browser = new Browser({})
await browser.start()
stat('start')
for (let i = 1; i <= 10; i += 1) {
  const page = await browser.newPage()
  await page.goto('about:blank')
  await page.close()
  if (i % 2 === 0) stat(`after ${i} open/close`)
}
await new Promise((r) => setTimeout(r, 5000))
stat('after 5s idle')
await browser.close()
await new Promise((r) => setTimeout(r, 3000))
stat('after close')
