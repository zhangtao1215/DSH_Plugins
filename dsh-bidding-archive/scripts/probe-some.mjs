import { writeFile } from 'node:fs/promises'
import { probe } from '../src/crawl.js'
const out = process.argv[2]
const regions = process.argv.slice(3)
const result = await probe({ regions, navAttempts: 1, listWaitMs: 8000, timeoutMs: 15000, navTimeoutMs: 25000, requestDelayMs: 500 })
await writeFile(out, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
for (const e of result.results) console.log(`${e.ok ? 'OK  ' : 'FAIL'} ${e.code}\t${e.items}\t${e.error || ''}`)
