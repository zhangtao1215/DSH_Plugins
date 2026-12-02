import { execSync } from 'node:child_process'
import { Browser } from '../src/browser.js'

const stat = (label) => {
  const out = execSync("ps -eo rss,args | grep -F 'ms-playwright/chromium-' | grep -v grep || true", { encoding: 'utf8' })
  const rows = out.trim().split('\n').filter(Boolean)
  const rss = rows.reduce((sum, row) => sum + Number(row.trim().split(/\s+/)[0]), 0)
  console.log(`${label}: procs=${rows.length} rss=${Math.round(rss / 1024)}MB`)
}
stat('before')
const browser = new Browser({})
await browser.start()
stat('after start')
const p1 = await browser.newPage()
stat('after page1')
const p2 = await browser.newPage()
stat('after page2')
await p1.goto('https://www.shggzy.com/search/queryContents.jhtml?channelId=29', { timeoutMs: 30000, settleMs: 1500 })
stat('after goto')
await p1.close(); await p2.close()
stat('after page close')
await browser.close()
await new Promise((r) => setTimeout(r, 3000))
stat('after browser close +3s')
