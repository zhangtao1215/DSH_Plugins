# 招投标存档

从全国及省级公共资源交易平台采集**中标类公告**（中标结果、中标候选人、成交/结果公示），并把**原文**完整留存：HTML、单页 PDF、全部附件，另加 xlsx/csv/sqlite 明细表。运行结束后可复制到你指定的 NAS 挂载路径并逐文件校验。

## 能做什么

- **只采中标**：插件只归档中标/成交/结果/候选人公告，没有招标或全量开关；已切中标频道的站点直接取该频道，其余站点自动从导航发现中标栏目，找不到时按标题过滤，翻页时同样校验。默认再按 `topic: "ct"` 只保留 CT（计算机断层扫描/体层摄影）主题，`topic: "none"` 可采集全部中标公告。
- **标题 + 正文匹配**：默认 `topicScan: "content"`，标题没有 CT 时抓详情正文判断，覆盖“标题是 XX 医院影像设备采购中标公告、正文才写 CT”的情况。
- **过滤**：支持关键词（空格分词，全部命中）与发布日期区间。
- **留存原文**：每条公告保存渲染后的 `page.html`、`page.pdf`（A4，带页码）、`page.txt`，并把详情页里的附件按原文件名下载到 `attachments/`。
- **结构化**：一次运行生成 `index/records.xlsx`、`index/records.csv` 和 `index/archive.db`；`manifest.json` 记录站点结果与失败原因。
- **备份**：`bidding_backup` 复制运行目录到 NAS 挂载点，校验文件集合与字节数，可选 sha256；写入 `BACKUP.json`。
- **可定时**：配置 `autoCrawl` 后每天固定时间自动采集并备份。

## 工具

| 工具 | 用途 |
| --- | --- |
| `bidding_sites` | 查看已配置平台、列表 URL、渲染方式、验证状态 |
| `bidding_probe` | 只探测列表页，报告每个站点能解析多少条**中标**公告，用于覆盖自检 |
| `bidding_crawl` | 正式采集（仅中标），支持 `topic` 与 `background` 后台运行 |
| `bidding_job` | 查询进度、列出任务、取消任务 |
| `bidding_backup` | 复制运行目录到 NAS 并校验 |
| `bidding_query` | 在归档索引中检索 |
| `bidding_config` | 查看/设置数据存档路径（持久化到 `~/.dsh/bidding-archive/settings.json`） |

## 典型用法

```
bidding_probe(regions: ["all"])
bidding_crawl(regions: ["guangdong","zhejiang"], keyword: "污水处理", pages: 3,
              maxItems: 40, backupDir: "/mnt/nas/招标存档", background: true)
bidding_job(action: "status", jobId: "bid-...")
bidding_query(runDir: "~/bidding-archive/run-20261202-082551", keyword: "运维")
```

## 配置项

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `requestDelayMs` | 1200 | 请求间隔（毫秒） |
| `maxAttachmentMb` | 100 | 单附件大小上限 |
| `archiveDir` | `~/bidding-archive` | 数据存档根目录；每次运行新建 `run-<时间戳>/` |
| `chromePath` | 自动 | Chromium/Chrome 路径；PDF 与 JS 页面需要 |
| `proxy` | 空 | HTTP(S) 代理 |
| `autoCrawl` | 关闭 | `enabled/time/regions/keyword/topic/pages/maxItems/backupDir` |

NAS 路径由调用参数传入：`bidding_crawl.backupDir` 或 `bidding_backup.destDir`，必须是本机已挂载目录。

## 覆盖

内置 33 个站点（31 省 + 全国平台 + 中国政府采购网），上一轮探测 28 个可用；改为只采中标后，部分只配置招标栏目的站点可能返回 0 条，以当前 `bidding_probe` 为准。完整的地区/平台/取数方式/探测结果见 [COVERAGE.md](COVERAGE.md)。

## 局限

- 登录、验证码、IP 白名单或需要签名的接口不会被绕过；这类站点在 `bidding_probe` 中显示 `ok=false` 并给出原因。
- 列表分页参数按站点配置；未知分页只取第一页（对每日增量通常够用）。
- 政府站点会改版：域名/路径变化后需要更新 `src/sites.data.json`，或先用 `bidding_probe` 定位问题。
- 附件只下载详情页直接链接的文件；需要二次 POST 才能取到的文件会记录在 `meta.json` 的 `attachmentErrors` 中。

## 合规

仅采集公开页面，保持 1.2 秒以上请求间隔，不绕过访问控制；存档用于检索、留证与研究，转载内容请遵守原站点条款。
