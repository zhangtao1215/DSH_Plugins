import { writeFile } from 'node:fs/promises'
import { probe } from '../src/crawl.js'

const out = process.argv[2] || 'province-probe.json'
const topic = process.argv[3] || 'none'
const result = await probe({
  regions: ['all'], topic,
  navAttempts: 1, listWaitMs: 5000, siteTimeoutMs: 60000,
  timeoutMs: 15000, navTimeoutMs: 30000, requestDelayMs: 250,
})
await writeFile(out, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
for (const e of result.results) {
  console.log(`${e.ok ? 'OK  ' : 'FAIL'} ${e.code}\t${e.name}\t${e.items}\t${e.error || ''}`)
}
console.log(`healthy ${result.healthy}/${result.total}`)
