import { Browser } from '../src/browser.js'
import { rowsFromBrowser } from '../src/list.js'

const target = process.argv[2] || 'https://www.ggzy.gov.cn/deal/dealList.html'
const browser = new Browser({})
try {
  await browser.start()
  const page = await browser.newPage()
  await page.goto(target, { timeoutMs: 45000, settleMs: 2500 })
  const anchors = await page.anchorRows()
  console.log('anchors', anchors.length)
  const rows = rowsFromBrowser(anchors, {}, target)
  console.log('rows', rows.length)
  for (const row of rows.slice(0, 8)) console.log(row.publishDate, '|', row.title.slice(0, 50), '|', row.url.slice(0, 100))
  console.log('html bytes', (await page.html()).length, '| title', await page.title())
  await page.close()
} catch (error) {
  console.error('ERR', error.message)
} finally {
  await browser.close()
}
