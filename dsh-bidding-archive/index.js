/**
 * dsh-bidding-archive — crawl province-level award notices (中标/成交/结果),
 * archive the original pages (HTML + PDF + attachments), write xlsx/csv/sqlite
 * tables, and back the run up to a user-provided NAS mount path. Award-only:
 * tender (招标/采购) notices are never collected or archived.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { crawl, defaultOutDir, probe, resolveSites, VERSION } from './src/crawl.js'
import { backupRun, latestRun } from './src/backup.js'
import { queryIndex } from './src/db.js'
import { cancelAll, cancelJob, getJob, jobSummary, listJobs, startJob } from './src/jobs.js'
import { allRegionCodes, sites } from './src/sites.js'
import { localDateString } from './src/util.js'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export const inject = ['tools', 'webServer']

/** Settings exposed by the plugin manager (Plugins → 招投标存档 → 配置). */
export const Config = z.object({
  archiveDir: z.string()
    .description('数据存档根目录。每次运行会在其下新建 run-<时间戳>/；留空则用 ~/bidding-archive。')
    .default(''),
  defaultOutDir: z.string()
    .description('兼容旧配置名；archiveDir 为空时回退到这里。')
    .default(''),
  requestDelayMs: z.number().description('请求间隔（毫秒），越大越礼貌。').default(1200),
  maxAttachmentMb: z.number().description('单个附件大小上限（MB）。').default(100),
  chromePath: z.string().description('Chrome/Chromium 路径；留空自动探测。').default(''),
  proxy: z.string().description('出站代理，如 http://127.0.0.1:7897；留空直连。').default(''),
  autoCrawl: z.object({
    enabled: z.boolean().description('启用每日定时采集中标数据。').default(false),
    time: z.string().description('本地时间 HH:MM。').default('08:30'),
    regions: z.array(z.string()).description("地区代码列表，['all'] 表示全部站点。").default(['all']),
    keyword: z.string().description('标题关键词过滤。').default(''),
    topic: z.string().description('主题过滤，默认 ct；none 关闭。').default('ct'),
    topicScan: z.string().description('title 或 content；content 会抓正文判断。').default('content'),
    pages: z.number().description('每站列表页数。').default(1),
    maxItems: z.number().description('单次最多存档条数。').default(20),
    backupDir: z.string().description('定时任务备份的 NAS 路径；留空不备份。').default(''),
    outDir: z.string().description('定时任务的存档根目录；留空用 archiveDir。').default(''),
  }).description('可选的每日定时任务。').default({ enabled: false, time: '08:30', regions: ['all'], keyword: '', topic: 'ct', topicScan: 'content', pages: 1, maxItems: 20, backupDir: '', outDir: '' }),
})

const DEFAULT_SETTINGS = {
  chromePath: '',
  proxy: '',
  requestDelayMs: 1200,
  timeoutMs: 20000,
  navTimeoutMs: 30000,
  settleMs: 900,
  maxAttachmentMb: 100,
  archiveDir: '',
  defaultOutDir: '',
  autoCrawl: null,
}

function settingsOf(config) {
  const merged = { ...DEFAULT_SETTINGS, ...(config || {}) }
  merged.autoCrawl = config?.autoCrawl?.enabled === true ? config.autoCrawl : null
  return merged
}

const STATE_FILE = path.join(homedir(), '.dsh', 'bidding-archive', 'settings.json')

async function readState() {
  try {
    return JSON.parse(await readFile(STATE_FILE, 'utf8'))
  } catch {
    return {}
  }
}

async function writeState(patch) {
  const next = { ...(await readState()), ...patch }
  await mkdir(path.dirname(STATE_FILE), { recursive: true })
  await writeFile(STATE_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

/** Archive root precedence: call argument > plugin config > saved state > default. */
async function archiveRootFor(configValue, explicit) {
  const state = await readState()
  return explicit || configValue || state.archiveDir || defaultOutDir()
}

function text(value) {
  return [{ type: 'text', text: value }]
}

function progressLabel(event) {
  if (!event) return ''
  if (event.phase === 'list') return `列表 ${event.site} 第 ${event.page} 页`
  if (event.phase === 'site-done') return `${event.site}：${event.found} 条${event.error ? `（${event.error}）` : ''}`
  if (event.phase === 'archive') return `存档 ${event.current}/${event.total} ${event.regionName || ''} ${String(event.title || '').slice(0, 40)}`
  if (event.phase === 'archived') return `完成 ${event.current}/${event.total} ${event.status}`
  if (event.phase === 'log') return event.message
  return event.error ? `错误：${event.error}` : event.phase
}

export function apply(ctx, config) {
  const settings = settingsOf(config)
  const outRootDefault = settings.archiveDir || settings.defaultOutDir || defaultOutDir()

  ctx.effect(() => {
    const disposers = []

    // Visual configuration panel backend: the bundle page's client half reads
    // and writes the archive path through this same-origin route.
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/bidding-archive/config',
      handler: async (request, response) => {
        const send = (status, body) => {
          response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify(body))
        }
        try {
          if (request.method === 'GET' || request.method === 'HEAD') {
            const state = await readState()
            return send(200, {
              archiveDir: await archiveRootFor(settings.archiveDir || settings.defaultOutDir),
              source: state.archiveDir || 'default',
            })
          }
          if (request.method === 'POST') {
            let raw = ''
            for await (const chunk of request) raw += chunk
            let body
            try {
              body = JSON.parse(raw || '{}')
            } catch {
              return send(400, { ok: false, error: 'invalid JSON' })
            }
            const target = String(body?.archiveDir ?? '').trim()
            if (!target) return send(400, { ok: false, error: 'archiveDir is empty' })
            await writeState({ archiveDir: target })
            return send(200, { ok: true, archiveDir: target })
          }
          return send(405, { ok: false, error: 'method not allowed' })
        } catch (error) {
          return send(500, { ok: false, error: String(error?.message || error) })
        }
      },
    }))

    disposers.push(
      ctx.tools.register(defineTool({
        name: 'bidding_sites',
        description:
          'List the award-notice (中标/成交/结果) sites this plugin can crawl: province code, platform name, list URL, '
          + 'render mode (static/js), and whether the URL was verified from this machine. Call it first to choose regions.',
        parameters: {
          region: { type: 'string', description: 'Optional filter: region code or Chinese name, e.g. guangdong or 广东.' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              total: { type: 'integer' },
              regions: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    code: { type: 'string' },
                    name: { type: 'string' },
                    platform: { type: 'string' },
                    listUrl: { type: 'string' },
                    render: { type: 'string' },
                    verified: { type: 'boolean' },
                    note: { type: 'string' },
                  },
                },
              },
            },
          },
          render: (_args, value) => text(
            value.regions
              .map((r) => `${r.code}\t${r.name}\t${r.platform}\t${r.render}${r.verified ? '' : '\t未验证'}`)
              .join('\n') + `\n\n共 ${value.total} 个站点`,
          ),
        },
        execute(args) {
          const filter = String(args?.region || '').trim()
          const list = (filter
            ? sites().filter((site) => site.code === filter || site.name.includes(filter) || site.name === filter)
              : sites()
          ).map((site) => ({
            code: site.code,
            name: site.name,
            platform: site.platform,
            listUrl: site.list?.url || site.home || '',
            render: site.render || 'auto',
            verified: site.verified !== false,
            note: site.note || '',
          }))
          return Promise.resolve({ total: list.length, regions: list })
        },
      })),
    )

    disposers.push(
      ctx.tools.register(defineTool({
        name: 'bidding_crawl',
        description:
          'Crawl **award notices only** (中标/成交/结果/候选人公示) from province platforms and archive each notice: raw HTML, '
          + 'a single-page PDF, every attachment, plus xlsx/csv/sqlite tables and manifest.json under a new run directory. '
          + 'Tender (招标/采购) notices are never archived. Award channels are used where configured; elsewhere the plugin '
          + 'discovers the award channel or filters list titles. '
          + 'Optionally copies the finished run to a NAS path that must already be mounted locally. '
          + 'Long runs: pass background=true and poll bidding_job.',
        parameters: {
          regions: {
            type: 'array',
            items: { type: 'string' },
            description: "Region codes such as ['guangdong','zhejiang'], Chinese names, or ['all'] for every configured site. Defaults to ['all'].",
          },
          keyword: { type: 'string', description: 'Keep notices whose title contains every space-separated word, e.g. "污水处理 运维".' },
          topic: {
            type: 'string',
            description: 'Topic filter. Default "ct" keeps medical CT (computed tomography) notices; "none" disables it; any other word is matched literally.',
          },
          topicScan: {
            type: 'string',
            enum: ['title', 'content'],
            description: 'content (default): when the title lacks the topic, fetch the notice body and keep it if the body mentions it; title: title-only matching (faster).',
          },
          since: { type: 'string', description: 'Earliest publish date YYYY-MM-DD; notices without a parsed date are kept.' },
          until: { type: 'string', description: 'Latest publish date YYYY-MM-DD.' },
          pages: { type: 'integer', description: 'List pages to read per region (1-20, default 1).' },
          maxItems: { type: 'integer', description: 'Maximum notices to archive in this run (default 20, max 500).' },
          archiveDir: { type: 'string', description: '数据存档根目录（本次运行）；留空用插件配置 archiveDir。会在其下新建 run-<时间戳>/。' },
          outDir: { type: 'string', description: '同 archiveDir（兼容旧参数）；两者都给时 archiveDir 优先。' },
          pdf: { type: 'boolean', description: 'Render a single-page PDF of each notice (default true; needs Chrome/Chromium).' },
          attachments: { type: 'boolean', description: 'Download notice attachments (default true).' },
          screenshot: { type: 'boolean', description: 'Also save a full-page PNG screenshot (default false).' },
          backupDir: {
            type: 'string',
            description: 'NAS path already mounted on this machine, e.g. /mnt/nas/招标存档. When set, the run is copied there and byte-verified.',
          },
          background: { type: 'boolean', description: 'Return a job id immediately instead of waiting for the run (default false).' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              jobId: { type: 'string' },
              status: { type: 'string' },
              runId: { type: 'string' },
              outDir: { type: 'string' },
              manifestPath: { type: 'string' },
              archived: { type: 'integer' },
              found: { type: 'integer' },
              failed: { type: 'integer' },
              attachments: { type: 'integer' },
              warnings: { type: 'array', items: { type: 'string' } },
              backup: { type: 'json' },
              items: { type: 'json' },
              sites: { type: 'json' },
            },
          },
          render: (_args, value) => {
            if (value.jobId && value.status === 'running') {
              return text(
                `后台任务已启动：${value.jobId}\n用 bidding_job(action="status", jobId="${value.jobId}") 查看进度；`
                + `完成后结果在 ${value.outDir || '运行目录'}。`,
              )
            }
            const lines = [
              `运行 ${value.runId || ''} 完成：存档 ${value.archived ?? 0} 条，失败 ${value.failed ?? 0} 条，`
              + `发现 ${value.found ?? 0} 条，附件 ${value.attachments ?? 0} 个。`,
              `目录：${value.outDir || ''}`,
              `清单：${value.manifestPath || ''}`,
            ]
            if (value.backup) {
              const backup = value.backup
              lines.push(`NAS 备份：${backup.target}（${backup.verified ? '校验通过' : '校验未通过'}，${backup.destFiles} 个文件）`)
            }
            if (value.warnings?.length) lines.push(`提示：\n- ${value.warnings.join('\n- ')}`)
            if (value.items?.length) {
              lines.push('样例：')
              for (const item of value.items.slice(0, 8)) {
                lines.push(`- [${item.region}] ${String(item.title).slice(0, 50)} ${item.publishDate} ${item.status}`)
              }
            }
            return text(lines.join('\n'))
          },
        },
        timeoutMs: 30 * 60 * 1000,
        async execute(args) {
          const options = {
            regions: args.regions?.length ? args.regions : ['all'],
            keyword: args.keyword || '',
            topic: args.topic || 'ct',
            topicScan: args.topicScan || 'content',
            since: args.since || '',
            until: args.until || '',
            pages: args.pages ?? 1,
            maxItems: args.maxItems ?? 20,
            outDir: args.archiveDir || args.outDir || outRootDefault,
            pdf: args.pdf !== false,
            attachments: args.attachments !== false,
            screenshot: args.screenshot === true,
            chromePath: settings.chromePath,
            proxy: settings.proxy,
            requestDelayMs: settings.requestDelayMs,
            timeoutMs: settings.timeoutMs,
            navTimeoutMs: settings.navTimeoutMs,
            settleMs: settings.settleMs,
            maxAttachmentMb: settings.maxAttachmentMb,
          }
          if (!resolveSites(options.regions).length) {
            throw new Error(`没有匹配的地区。可用代码：${allRegionCodes().join(', ')}`)
          }

          const runOnce = async (signal, progress) => {
            const result = await crawl({
              ...options,
              outDir: await archiveRootFor(settings.archiveDir || settings.defaultOutDir, args.archiveDir || args.outDir),
              signal,
              onProgress: (event) => progress(progressLabel(event)),
            })
            if (args.backupDir) {
              progress('正在备份到 NAS…')
              result.backup = await backupRun({ sourceDir: result.outDir, destDir: args.backupDir })
            }
            return result
          }

          if (args.background === true) {
            const job = startJob({
              kind: 'crawl',
              label: `采集 ${options.regions.join(',')} ${options.keyword || ''}`.trim(),
              run: runOnce,
            })
            return { jobId: job.id, status: 'running', outDir: options.outDir }
          }

          const result = await runOnce(undefined, () => {})
          return {
            runId: result.runId,
            outDir: result.outDir,
            manifestPath: result.manifestPath,
            archived: result.stats.archived,
            found: result.stats.itemsFound,
            failed: result.stats.failed,
            attachments: result.stats.attachments,
            warnings: result.warnings,
            ...(result.backup ? { backup: result.backup } : {}),
            items: result.items,
            sites: result.sites,
          }
        },
      })),
    )

    disposers.push(
      ctx.tools.register(defineTool({
        name: 'bidding_job',
        description: 'Check, list or cancel background crawl jobs started with bidding_crawl background=true.',
        parameters: {
          action: { type: 'string', enum: ['status', 'list', 'cancel'], description: 'status needs jobId; list shows recent jobs; cancel aborts a running job.' },
          jobId: { type: 'string', description: 'Job id from bidding_crawl.' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ok: { type: 'boolean' },
              job: { type: 'json' },
              jobs: { type: 'json' },
              error: { type: 'string' },
            },
          },
          render: (_args, value) => {
            if (value.jobs) {
              return text(value.jobs.map((job) => `${job.id}\t${job.status}\t${job.label}\t${job.message}`).join('\n') || '没有任务')
            }
            const job = value.job
            if (!job) return text(value.error || 'unknown job')
            const lines = [
              `${job.id} ${job.status} — ${job.label}`,
              `开始：${job.startedAt}${job.finishedAt ? `，结束：${job.finishedAt}` : ''}`,
              `进度：${job.message}`,
            ]
            if (job.error) lines.push(`错误：${job.error}`)
            if (job.logs?.length) lines.push(`日志：\n${job.logs.join('\n')}`)
            if (job.result) {
              lines.push(`结果：${job.result.outDir || ''}`)
              if (job.result.stats) lines.push(`存档 ${job.result.stats.archived} / 失败 ${job.result.stats.failed}`)
              if (job.result.backup) lines.push(`备份：${job.result.backup.target}（${job.result.backup.verified ? '已校验' : '未通过'}）`)
            }
            return text(lines.join('\n'))
          },
        },
        execute(args) {
          if (args.action === 'list') return Promise.resolve({ ok: true, jobs: listJobs() })
          if (!args.jobId) return Promise.resolve({ ok: false, error: 'jobId is required for status/cancel' })
          if (args.action === 'cancel') {
            const outcome = cancelJob(args.jobId)
            return Promise.resolve({ ok: outcome.ok, error: outcome.error, job: jobSummary(getJob(args.jobId)) })
          }
          const job = getJob(args.jobId)
          if (!job) return Promise.resolve({ ok: false, error: `unknown job: ${args.jobId}` })
          return Promise.resolve({ ok: true, job: jobSummary(job) })
        },
      })),
    )

    disposers.push(
      ctx.tools.register(defineTool({
        name: 'bidding_backup',
        description:
          'Copy a finished run directory to a NAS path that is already mounted on this machine, then verify file counts, '
          + 'sizes and (optionally) sha256 hashes. Writes BACKUP.json at the destination.',
        parameters: {
          sourceDir: { type: 'string', description: '要备份的运行目录；留空则用 archiveDir 下最近一次运行。' },
          destDir: { type: 'string', description: 'Destination root on the NAS, e.g. /mnt/nas/招标存档.' },
          deepVerify: { type: 'boolean', description: 'Compare sha256 of every file; slower on network shares (default false).' },
          move: { type: 'boolean', description: 'Delete the local run after a verified backup (default false).' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              target: { type: 'string' },
              copiedFiles: { type: 'integer' },
              bytes: { type: 'number' },
              verified: { type: 'boolean' },
              reportPath: { type: 'string' },
              missing: { type: 'array', items: { type: 'string' } },
              sizeMismatch: { type: 'array', items: { type: 'string' } },
              hashMismatch: { type: 'array', items: { type: 'string' } },
            },
          },
          render: (_args, value) => text(
            `备份到 ${value.target}\n文件 ${value.copiedFiles} 个，${value.bytesHuman || value.bytes} 字节\n`
            + `校验：${value.verified ? '通过' : '未通过'}`
            + (value.missing?.length ? `\n缺失：${value.missing.slice(0, 5).join(', ')}` : '')
            + (value.sizeMismatch?.length ? `\n大小不一致：${value.sizeMismatch.slice(0, 5).join(', ')}` : '')
            + `\n报告：${value.reportPath}`,
          ),
        },
        timeoutMs: 30 * 60 * 1000,
        async execute(args) {
          const source = args.sourceDir || (await latestRun(await archiveRootFor(settings.archiveDir || settings.defaultOutDir)))
          if (!source || !args.destDir) throw new Error('destDir is required (and sourceDir, or at least one run under archiveDir)')
          return backupRun({
            sourceDir: source,
            destDir: args.destDir,
            deepVerify: args.deepVerify === true,
            move: args.move === true,
          })
        },
      })),
    )

    disposers.push(
      ctx.tools.register(defineTool({
        name: 'bidding_query',
        description: 'Search the sqlite index of an archived run by keyword, region or publish-date range.',
        parameters: {
          runDir: { type: 'string', description: 'Run directory, e.g. ~/bidding-archive/run-20260101-083000.' },
          dbPath: { type: 'string', description: 'Direct path to index/archive.db; overrides runDir.' },
          keyword: { type: 'string', description: 'Substring match on title or platform.' },
          region: { type: 'string', description: 'Region code or Chinese name.' },
          since: { type: 'string', description: 'Earliest publish date YYYY-MM-DD.' },
          until: { type: 'string', description: 'Latest publish date YYYY-MM-DD.' },
          limit: { type: 'integer', description: 'Rows to return, 1-500 (default 50).' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              total: { type: 'integer' },
              returned: { type: 'integer' },
              rows: { type: 'json' },
            },
          },
          render: (_args, value) => {
            if (!value.returned) return text(`没有匹配记录（索引共 ${value.total} 条）`)
            const lines = value.rows.map((row) => `${row.publishDate}\t${row.regionName}\t${row.title}\t${row.localDir}`)
            return text(`匹配 ${value.total} 条，显示 ${value.returned} 条：\n${lines.join('\n')}`)
          },
        },
        async execute(args) {
          const path = await import('node:path')
          const fs = await import('node:fs/promises')
          let dbPath = args.dbPath || ''
          if (!dbPath) {
            if (!args.runDir) throw new Error('runDir or dbPath is required')
            dbPath = path.join(args.runDir, 'index', 'archive.db')
          }
          await fs.access(dbPath)
          return queryIndex(dbPath, {
            keyword: args.keyword,
            region: args.region,
            since: args.since,
            until: args.until,
            limit: args.limit,
          })
        },
      })),
    )

    disposers.push(
      ctx.tools.register(defineTool({
        name: 'bidding_config',
        description:
          'View or set the data archive root at runtime. A set path is saved to ~/.dsh/bidding-archive/settings.json and '
          + 'becomes the default archiveDir for bidding_crawl and bidding_backup (a call argument still overrides it).',
        parameters: {
          action: { type: 'string', enum: ['get', 'set'], required: true, description: 'get shows the effective archive path; set saves a new one.' },
          archiveDir: { type: 'string', description: 'Absolute path for set, e.g. /mnt/nas/招标存档 or ~/bidding-archive.' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ok: { type: 'boolean' },
              archiveDir: { type: 'string' },
              stateFile: { type: 'string' },
              error: { type: 'string' },
            },
          },
          render: (_args, value) => text(
            value.ok
              ? `数据存档路径：${value.archiveDir}\n配置保存在：${value.stateFile}`
              : `失败：${value.error}`,
          ),
        },
        async execute(args) {
          if (args.action === 'set') {
            if (!args.archiveDir || !String(args.archiveDir).trim()) {
              return { ok: false, error: 'archiveDir is required for set' }
            }
            const saved = args.archiveDir.trim()
            await writeState({ archiveDir: saved })
            return { ok: true, archiveDir: saved, stateFile: STATE_FILE }
          }
          const state = await readState()
          return {
            ok: true,
            archiveDir: await archiveRootFor(settings.archiveDir || settings.defaultOutDir),
            stateFile: STATE_FILE,
            ...(state.archiveDir ? {} : {}),
          }
        },
      })),
    )

    disposers.push(
      ctx.tools.register(defineTool({
        name: 'bidding_probe',
        description:
          'Probe configured sites without archiving: fetch each list page, report how many AWARD notices parse, and show samples. '
          + 'Use it to confirm coverage before a long crawl or after a site redesign.',
        parameters: {
          regions: { type: 'array', items: { type: 'string' }, description: "Region codes or ['all'] (default)." },
          topic: {
            type: 'string',
            description: 'Topic filter used when counting. Default "ct"; "none" counts every award notice.',
          },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              total: { type: 'integer' },
              healthy: { type: 'integer' },
              note: { type: 'string' },
              results: { type: 'json' },
            },
          },
          render: (_args, value) => {
            const lines = value.results.map((entry) => (
              `${entry.ok ? 'OK ' : 'FAIL'}\t${entry.name}\t${entry.items} 条\t${entry.error || ''}`
            ))
            return text(`${value.healthy}/${value.total} 个站点可解析\n${lines.join('\n')}\n${value.note}`)
          },
        },
        timeoutMs: 20 * 60 * 1000,
        async execute(args) {
          return probe({
            regions: args.regions?.length ? args.regions : ['all'],
            topic: args.topic || 'ct',
            topicScan: args.topicScan || 'content',
            chromePath: settings.chromePath,
            proxy: settings.proxy,
            requestDelayMs: settings.requestDelayMs,
            timeoutMs: settings.timeoutMs,
            navTimeoutMs: settings.navTimeoutMs,
          })
        },
      })),
    )

    // Optional built-in schedule: one daily run at a local HH:MM.
    let timer
    const auto = settings.autoCrawl
    if (auto && auto.enabled === true) {
      const at = /^\d{1,2}:\d{2}$/.test(String(auto.time || '')) ? String(auto.time) : '08:30'
      let lastDay = ''
      timer = setInterval(() => {
        const now = new Date()
        const stamp = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
        const day = localDateString(now)
        if (stamp !== at || lastDay === day) return
        lastDay = day
        startJob({
          kind: 'auto-crawl',
          label: `每日采集 ${at}`,
          run: async (signal, progress) => {
            const result = await crawl({
              regions: auto.regions?.length ? auto.regions : ['all'],
              keyword: auto.keyword || '',
              topic: auto.topic || 'ct',
              topicScan: auto.topicScan || 'content',
              pages: auto.pages ?? 1,
              maxItems: auto.maxItems ?? 20,
              outDir: auto.outDir || outRootDefault,
              pdf: true,
              attachments: true,
              chromePath: settings.chromePath,
              proxy: settings.proxy,
              requestDelayMs: settings.requestDelayMs,
              signal,
              onProgress: (event) => progress(progressLabel(event)),
            })
            if (auto.backupDir) {
              progress('正在备份到 NAS…')
              result.backup = await backupRun({ sourceDir: result.outDir, destDir: auto.backupDir })
            }
            return result
          },
        })
      }, 60_000)
      timer.unref?.()
    }

    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          /* ignore */
        }
      }
      if (timer) clearInterval(timer)
      cancelAll()
    }
  })
}

export const name = 'dsh-bidding-archive'
export { VERSION, latestRun }
