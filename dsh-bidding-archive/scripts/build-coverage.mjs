/** Render docs/COVERAGE.md from src/sites.data.json. */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const sites = JSON.parse(await readFile(path.join(process.cwd(), 'src', 'sites.data.json'), 'utf8'))
const rows = sites.map((site) => {
  const status = site.verified ? '可用' : '待修复'
  const probe = site.lastProbe ? `${site.lastProbe.items} 条` : '-'
  return `| ${site.name} | ${site.platform} | ${site.render === 'js' ? '浏览器渲染' : site.render === 'static' ? '静态 HTML' : '自动'} | ${status} | ${probe} |`
})

const markdown = `# 站点覆盖表

由 \`scripts/build-coverage.mjs\` 从 \`src/sites.data.json\` 生成，探测时间 ${new Date().toISOString().slice(0, 10)}。
“可用”表示最近一次 \`bidding_probe\` 能从列表页解析出公告；失败原因见 \`bidding_sites\` 的 note 或 \`bidding_probe\` 输出。

| 地区 | 平台 | 取数方式 | 状态 | 列表页可解析 |
| --- | --- | --- | --- | --- |
${rows.join('\n')}

## 已知限制

- 登录、验证码、IP 白名单、参数签名或动态防护（如瑞数）的站点不会被绕过，会在探测中显示失败原因。
- 分页参数按站点配置；未确认分页的站点默认只读第一页，足以做每日增量。
- 平台改版后，更新 \`src/sites.data.json\` 或重新运行调研脚本即可，无需改代码。
`
await writeFile(path.join(process.cwd(), 'docs', 'COVERAGE.md'), markdown, 'utf8')
console.log(`wrote docs/COVERAGE.md (${sites.length} sites, ${sites.filter((s) => s.verified).length} verified)`)
