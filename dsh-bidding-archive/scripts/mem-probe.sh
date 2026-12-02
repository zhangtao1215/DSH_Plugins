#!/usr/bin/env bash
# Sample memory/thread usage while a crawl runs, to separate Chromium cost from host cost.
set -u
cd "$(dirname "$0")/.."
OUT=crawl-mem.csv
echo "ts,used_mib,avail_mib,chrome_procs,chrome_rss_mib,node_rss_mib,threads" > "$OUT"
(
  node -e "
import('./src/crawl.js').then(async ({crawl}) => {
  const r = await crawl({regions:['shanghai'], maxItems:2, pages:1, outDir: process.cwd()+'/mem-test', pdf:true, attachments:true, requestDelayMs:500, listWaitMs:5000});
  console.log('DONE', JSON.stringify(r.stats));
}).catch(e => { console.error('FAIL', e); process.exit(1) })
" > mem-crawl.log 2>&1
) &
CRAWL_PID=$!
while kill -0 "$CRAWL_PID" 2>/dev/null; do
  used=$(free -m | awk '/^Mem:/{print $3}')
  avail=$(free -m | awk '/^Mem:/{print $7}')
  chrome_procs=$(pgrep -f 'ms-playwright/chromium-.*/chrome-linux64/chrome' | wc -l)
  chrome_rss=$(ps -eo rss,args | grep -F 'ms-playwright/chromium-' | grep -v grep | awk '{s+=$1} END {print int(s/1024)}')
  node_rss=$(ps -eo rss,args | grep -F 'node -e' | grep -v grep | awk '{s+=$1} END {print int(s/1024)}')
  threads=$(ps -eLf | wc -l)
  echo "$(date +%H:%M:%S),$used,$avail,${chrome_procs:-0},${chrome_rss:-0},${node_rss:-0},$threads" >> "$OUT"
  sleep 2
done
wait "$CRAWL_PID" 2>/dev/null
echo "crawl exit=$?"
tail -5 mem-crawl.log
echo '--- peak ---'
sort -t, -k2 -n "$OUT" | tail -3
echo "samples=$(wc -l < "$OUT")"
