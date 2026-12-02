import { Browser } from '../src/browser.js'

const urls = process.argv.slice(2)
const browser = new Browser({ headlessMode: process.env.DSH_BIDDING_HEADLESS || 'new' })
try {
  await browser.start()
  for (const url of urls) {
    const page = await browser.newPage()
    try {
      await page.goto(url, { timeoutMs: 35000, settleMs: 6000 })
      const html = await page.html()
      const anchors = await page.anchorRows()
      const text = await page.text()
      const title = await page.title()
      const noticeAnchors = anchors.filter((a) => /(招标|中标|成交|采购|公示)/.test(a.text || ''))
      console.log(`\n== ${url}\n title=${title.slice(0, 60)} html=${html.length} text=${text.length} anchors=${anchors.length} noticeAnchors=${noticeAnchors.length}`)
      console.log(' text head:', text.replace(/\s+/g, ' ').slice(0, 200))
      for (const a of noticeAnchors.slice(0, 3)) console.log('  -', (a.text || '').slice(0, 40), '|', (a.href || '').slice(0, 80))
      if (!noticeAnchors.length) {
        const sample = anchors.slice(0, 5).map((a) => (a.href || '').slice(0, 80))
        console.log(' anchor sample:', sample)
      }
    } catch (error) {
      console.log(`\n== ${url}\n ERROR ${error.message}`)
    } finally {
      await page.close().catch(() => {})
    }
  }
} finally {
  await browser.close()
}
