/** Capture XHR/JSON traffic of a page, to find the API behind a SPA list. */
import { Browser } from '../src/browser.js'

const url = process.argv[2]
const settleMs = Number(process.argv[3] || 12000)
if (!url) throw new Error('usage: node scripts/net-diagnose.mjs <url> [settleMs]')

const browser = new Browser({})
try {
  await browser.start()
  const page = await browser.newPage()
  const seen = new Map()
  const off = browser.cdp.on('Network.responseReceived', page.sessionId, async (event) => {
    const type = event.type
    if (type !== 'XHR' && type !== 'Fetch') return
    const { requestId, response } = event
    let body = ''
    try {
      const result = await browser.cdp.send('Network.getResponseBody', { requestId }, page.sessionId)
      body = result.base64Encoded ? Buffer.from(result.body, 'base64').toString('utf8') : result.body
    } catch {
      body = ''
    }
    seen.set(event.requestId, {
      url: response.url,
      status: response.status,
      mime: response.mimeType,
      body,
    })
  })
  await page.goto(url, { timeoutMs: 45000, settleMs })
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, settleMs)))
  off()
  const anchors = await page.anchorRows()
  const notices = anchors.filter((a) => a.text && /(招标|中标|成交|采购|公示|公告)/.test(a.text))
  console.log(`anchors=${anchors.length} notices=${notices.length} text=${(await page.text()).length}`)
  for (const notice of notices.slice(0, 3)) console.log('  notice:', notice.text.slice(0, 50), '|', notice.href.slice(0, 80))

  console.log(`\njson/xhr responses: ${seen.size}`)
  const rows = [...seen.values()]
    .filter((row) => /json|javascript|text\/plain/.test(row.mime) || row.body.trim().startsWith('{'))
    .sort((a, b) => b.body.length - a.body.length)
    .slice(0, 8)
  for (const row of rows) {
    console.log(`\n[${row.status}] ${row.mime} ${row.url.slice(0, 130)}`)
    console.log('  body:', row.body.replace(/\s+/g, ' ').slice(0, 300))
  }
  await page.close()
} finally {
  await browser.close()
}
