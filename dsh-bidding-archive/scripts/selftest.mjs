import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { decodeEntities, extractLinks } from '../src/html.js'
import { extractListItems, isAwardNotice, isAwardTitle, isNonAwardTitle } from '../src/list.js'
import { openIndex, queryIndex, toCsv } from '../src/db.js'
import { buildXlsx } from '../src/xlsx.js'
import { Browser, findChrome } from '../src/browser.js'
import { backupRun } from '../src/backup.js'
import { ensureDir, parseDate, shortId } from '../src/util.js'

const dir = await mkdtemp(path.join(tmpdir(), 'bid-selftest-'))
let failures = 0
async function test(name, fn) {
  try {
    await fn()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL ${name}: ${error.message}`)
  }
}

await test('entities and dates', () => {
  assert.equal(decodeEntities('&#x62DB;&#26631;&nbsp;&amp;'), '招标 &')
  assert.equal(parseDate('2026年11月30日'), '2026-11-30')
  assert.equal(parseDate('2026-11-30'), '2026-11-30')
  assert.equal(parseDate('11-30'), '2026-11-30')
  assert.equal(parseDate('无日期'), '')
  assert.equal(shortId('a'), shortId('a'))
})

await test('list extraction from table layout', () => {
  const html = `
  <ul class="list">
    <li><a href="/jygg/202611/t20261130_123.html">某市污水处理厂设备采购项目招标公告</a><span>2026-11-30</span></li>
    <li><a href="/jygg/202611/t20261129_456.html" title="某县道路工程中标结果公告">某县道路工程中标结果公告</a><span>2026-11-29</span></li>
    <li><a href="/login">登录</a></li>
  </ul>`
  const items = extractListItems(html, {}, 'https://example.gov.cn/jygg/index.html')
  assert.equal(items.length, 2)
  assert.equal(items[0].publishDate, '2026-11-30')
  assert.ok(items[0].url.startsWith('https://example.gov.cn/jygg/'))
})

await test('award-only gate rejects tender notices on any list', () => {
  assert.equal(isAwardTitle('某医院CT设备采购项目中标结果公告'), true)
  assert.equal(isAwardTitle('某医院CT设备采购项目中标候选人公示'), true)
  assert.equal(isAwardTitle('某医院CT设备采购项目成交公告'), true)
  assert.equal(isAwardTitle('某医院CT设备采购项目招标公告'), false)
  assert.equal(isAwardTitle('某医院CT设备采购项目废标公告'), false)
  assert.equal(isNonAwardTitle('某医院CT设备采购项目招标公告'), true)

  // A dedicated award channel may omit the keyword, but explicit tender/cancel
  // titles still must not reach the archive.
  assert.equal(isAwardNotice('某医院CT设备采购项目结果', { fromAwardChannel: true, topic: 'ct' }), true)
  assert.equal(isAwardNotice('某医院CT设备采购项目招标公告', { fromAwardChannel: true, topic: 'ct' }), false)
  assert.equal(isAwardNotice('某医院CT设备采购项目中标公告', { fromAwardChannel: false, topic: 'ct' }), true)
  assert.equal(isAwardNotice('某医院MRI设备采购项目中标公告', { fromAwardChannel: false, topic: 'ct' }), false)
  assert.equal(isAwardNotice('某医院MRI设备采购项目中标公告', { fromAwardChannel: false, topic: 'none' }), true)
})

await test('links resolve relative and protocol-relative urls', () => {
  const links = extractLinks('<a href="//cdn.example.com/a.pdf">附件1</a><a href="b.html">相对</a>', 'https://x.gov.cn/dir/')
  assert.equal(links.length, 2)
  assert.ok(links[0].href.startsWith('//cdn'))
})

await test('csv keeps BOM and escapes commas', () => {
  const csv = toCsv([{ id: 'a', title: '标题,含逗号' }])
  assert.ok(csv.startsWith('\uFEFF'))
  assert.ok(csv.includes('"标题,含逗号"'))
})

await test('xlsx is a valid zip package', async () => {
  const buffer = buildXlsx(['编号', '标题'], [['a1', '某项目招标公告']])
  assert.ok(buffer.length > 800)
  assert.equal(buffer.subarray(0, 2).toString(), 'PK')
  const file = path.join(dir, 't.xlsx')
  await import('node:fs/promises').then((fs) => fs.writeFile(file, buffer))
  const check = await import('node:child_process').then(({ execFileSync }) => {
    try {
      return execFileSync('unzip', ['-l', file], { encoding: 'utf8' })
    } catch {
      return ''
    }
  })
  if (check) assert.ok(check.includes('xl/worksheets/sheet1.xml'))
})

await test('sqlite index add and query', async () => {
  const dbPath = path.join(dir, 'index.db')
  const index = await openIndex(dbPath)
  if (!index.available) {
    console.log('     (node:sqlite unavailable, skipped)')
    return
  }
  index.add({
    id: 'x1', region: 'gd', regionName: '广东', platform: 'P', title: '污水处理招标公告',
    publishDate: '2026-11-30', url: 'https://example.com/1', localDir: dir,
    attachments: 2, attachmentBytes: 100, status: 'ok', fetchedAt: new Date().toISOString(),
  })
  index.close()
  const result = await queryIndex(dbPath, { keyword: '污水' })
  assert.equal(result.total, 1)
  assert.equal(result.rows[0].regionName, '广东')
})

await test('backup copies and verifies', async () => {
  const src = path.join(dir, 'run-x')
  await ensureDir(path.join(src, 'guangdong', 'p1', 'attachments'))
  await import('node:fs/promises').then((fs) => fs.writeFile(path.join(src, 'manifest.json'), '{}'))
  await import('node:fs/promises').then((fs) => fs.writeFile(path.join(src, 'guangdong', 'p1', 'attachments', 'a.pdf'), 'x'))
  const dest = path.join(dir, 'nas')
  const report = await backupRun({ sourceDir: src, destDir: dest })
  assert.equal(report.verified, true)
  assert.equal(report.sourceFiles, 2)
})

await test('chromium renders html to pdf', async () => {
  const executable = findChrome()
  if (!executable) {
    console.log('     (no chrome, skipped)')
    return
  }
  const browser = new Browser({ executablePath: executable })
  try {
    await browser.start()
    const page = await browser.newPage()
    const fixture = path.join(dir, 'fixture.html')
    await (await import('node:fs/promises')).writeFile(fixture, '<html><body><h1>招标公告测试</h1><p>2026-11-30</p></body></html>')
    await page.goto(`file://${fixture}`)
    const text = await page.text()
    assert.ok(text.includes('招标公告测试'))
    const pdf = path.join(dir, 'page.pdf')
    await page.pdf(pdf)
    const head = (await readFile(pdf)).subarray(0, 4).toString()
    assert.equal(head, '%PDF')
    await page.close()
  } finally {
    await browser.close()
  }
})

await rm(dir, { recursive: true, force: true })
console.log(failures ? `\n${failures} test(s) failed` : '\nall tests passed')
process.exit(failures ? 1 : 0)
