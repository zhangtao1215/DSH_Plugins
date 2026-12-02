import { Browser } from '../src/browser.js'

const url = process.argv[2]
const settleMs = Number(process.argv[3] || 8000)
const flags = process.argv.slice(4)
const browser = new Browser({ extraArgs: flags })
try {
  await browser.start()
  const page = await browser.newPage()
  await page.goto(url, { timeoutMs: 45000, settleMs })
  const text = await page.text()
  const anchors = await page.anchorRows()
  const notices = anchors.filter((a) => a.text && /(招标|中标|成交|采购|公示|公告)/.test(a.text))
  console.log(`title=${(await page.title()).slice(0, 40)} text=${text.length} anchors=${anchors.length} notices=${notices.length}`)
  for (const notice of notices.slice(0, 3)) console.log(' ', notice.text.slice(0, 45), '|', notice.href.slice(0, 70))
  await page.close()
} catch (error) {
  console.log('ERR', error.message)
} finally {
  await browser.close()
}
