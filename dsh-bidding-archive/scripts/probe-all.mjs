import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { probe } from '../src/crawl.js'

const out = process.argv[2] || path.join(process.cwd(), 'probe-results.json')
const result = await probe({ regions: ['all'], requestDelayMs: 800, timeoutMs: 15000, navTimeoutMs: 22000, navAttempts: 1, listWaitMs: 9000 })
await writeFile(out, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
console.log(`healthy ${result.healthy}/${result.total}`)
for (const entry of result.results) {
  console.log(`${entry.ok ? 'OK  ' : 'FAIL'} ${entry.code}\t${entry.name}\t${entry.items} 条\t${entry.error || ''}`)
}
