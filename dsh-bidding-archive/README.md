# 招投标存档（dsh-bidding-archive）

DeepSeek Harness 插件：从全国及各省公共资源交易平台采集**中标类公告**（中标结果、中标候选人、成交/结果公示），把每一条公告的**原始网页、PDF、附件**完整存档，生成 **xlsx / csv / sqlite** 三份明细表，并可一键备份到你指定的 NAS 路径。**只采中标，不采招标**；默认再按 **CT（计算机断层扫描/体层摄影）主题**过滤，可用 `topic` 切换或关闭。

- 采集：列表页 → 详情页 → 原文 HTML + 单页 PDF + 全部附件（doc/pdf/xls/zip/ofd…）
- 索引：`records.xlsx`、`records.csv`、`archive.db`（sqlite，可按关键词/地区/日期检索）
- 归档：每条公告一个目录，含 `page.html`、`page.pdf`、`page.txt`、`meta.json`、`attachments/`
- 备份：`bidding_backup` 复制到 NAS 挂载点并逐文件校验（可选 sha256），生成 `BACKUP.json`
- 零运行时依赖：HTTP、HTML 解析、XLSX 生成、Chromium 控制（CDP）全部内置，无需 playwright/puppeteer

## 安装

要求：DeepSeek Harness（Node ≥ 22.5，`node:sqlite` 可用）；生成 PDF 需要本机有 Chrome/Chromium（插件会自动查找，也可配置 `chromePath`）。

### 通过自定义插件索引安装（推荐）

插件索引统一放在 [DSH_Plugins](https://github.com/zhangtao1215/DSH_Plugins) 仓库的 `dsh-bidding-archive/` 下，每个插件一个路径；下面的地址就是符合 DSH 插件市场索引格式 1 的索引：

```
https://raw.githubusercontent.com/zhangtao1215/DSH_Plugins/main/dsh-bidding-archive/index.json
```

- **Plugins → Discover → Index sources**，添加上面的地址；
- 然后搜索 **dsh-bidding-archive** 或 **招投标存档**，点安装即可（索引把版本钉在具体 commit 上，安装结果可复现）。
- GitHub Raw 访问不畅时用 jsDelivr 镜像：

```
https://cdn.jsdelivr.net/gh/zhangtao1215/DSH_Plugins@main/dsh-bidding-archive/index.json
```

如果使用可视化插件市场（dshmarket），在 **插件市场 → 设置 → 插件目录 → Add catalog** 里填 `plugins.json` 的地址：

```
https://raw.githubusercontent.com/zhangtao1215/DSH_Plugins/main/dsh-bidding-archive/plugins.json
```

### 其他安装方式

本插件源码位于同仓库的 `dsh-bidding-archive/` 子目录：

1. **索引安装**（推荐）：见上面的 `index.json` 地址。
2. **直接按目录安装**（pnpm 支持 monorepo 子目录）：

```sh
dsh plugin add "git+https://github.com/zhangtao1215/DSH_Plugins.git#<commit>&path:/dsh-bidding-archive"
```

3. **本地开发**：克隆 `DSH_Plugins` 后，**Plugins → Add plugin** 选择 `dsh-bidding-archive/` 目录。

安装后新开一个会话，对 Agent 说：

> 用 bidding_probe 看一下全国和广东能不能抓到中标数据
> 用 bidding_crawl 抓广东最近三页的“污水处理”中标公告，附件都下载，存到 /mnt/nas/招标存档

## 采集范围

插件**只采中标类公告**，没有招标/全量的切换开关：

- 已配置 CT 中标源：**中国政府采购网 `kw=CT` 搜索**（`ccgp-ct`，每页 20 条，直接是 CT 中标/成交公告）。
- 其他中标频道：上海（`channelId=33`）、河北（`selectype=zhongbgg`）、云南（`getZbJgGgList` 接口）、北京（自动发现）。
- 其余站点会从列表页导航里自动发现“中标/成交/结果”栏目；找不到时按标题过滤（`中标|成交|结果|候选人`），可能为 0 条。
- 所有条目归档前都要过中标校验：中标频道直接采信，但标题显式属于“招标公告/采购公告/变更/终止/废标/流标”的仍会剔除；普通列表只保留中标类标题，翻页时同样生效。
- 主题过滤 `topic: "ct"`（默认）：标题需含 `CT / 计算机断层 / 断层扫描 / 体层摄影 / X射线计算机 / X线计算机`；`topic: "none"` 关闭，即采集全部中标公告；其他值按字面匹配。

## 工具

| 工具 | 作用 |
| --- | --- |
| `bidding_sites` | 列出已配置的省份/平台、列表页 URL、渲染方式与验证状态 |
| `bidding_probe` | 只探测列表页，报告每个站点能解析出多少条**中标类**公告（做覆盖自检） |
| `bidding_crawl` | 正式采集（仅中标类）：列表 → 详情 → HTML/PDF/附件/三表；支持 `topic` 与 `background` |
| `bidding_job` | 查看/列出/取消后台采集任务 |
| `bidding_backup` | 把一次运行目录复制到 NAS 挂载点并校验 |
| `bidding_query` | 在已归档运行的 sqlite 索引里按关键词/地区/日期检索 |
| `bidding_config` | 查看/设置数据存档路径（写入 `~/.dsh/bidding-archive/settings.json`） |

### 运行目录结构

```
<outDir>/run-20261202-082551/
├── manifest.json                # 本次运行的统计、站点结果、全部条目
├── index/
│   ├── records.xlsx
│   ├── records.csv
│   └── archive.db               # sqlite 索引
├── national/<日期>_<id>/
│   ├── page.html                # 原始网页（浏览器渲染后的 DOM）
│   ├── page.pdf                 # 单页 PDF（保留样式，可作留证）
│   ├── page.txt                 # 纯文本，便于全文 grep
│   ├── meta.json                # 标题/日期/URL/附件清单/状态
│   └── attachments/01-xxx.pdf   # 附件原样下载
└── <省份代码>/...
```

NAS 备份后目录形如 `<NAS>/run-20261202-082551/`，并多一个 `BACKUP.json` 记录文件数、字节数与校验结果。

## 配置

插件配置在 **Plugins → 招投标存档 → 配置**（或 profile 的 `cordis.patch.yml`）：

```yaml
requestDelayMs: 1200      # 请求间隔，礼貌抓取
maxAttachmentMb: 100      # 单附件大小上限
defaultOutDir: ''         # 运行目录根；空 = ~/bidding-archive
chromePath: ''            # 指定 Chrome/Chromium；空 = 自动探测
proxy: ''                 # 如 http://127.0.0.1:7897
autoCrawl:                # 可选内置定时任务（只采中标）
  enabled: false
  time: '08:30'
  regions: ['all']
  keyword: ''
  topic: 'ct'
  pages: 1
  maxItems: 20
  backupDir: ''           # 例如 /mnt/nas/招标存档；空则不自动备份
```

### 数据存档路径

两个地方可以填：

1. **可视化配置**：Plugins → 招投标存档 → **配置** → 「数据存档路径」输入框，填好点保存。
   也兼容配置文件里的 `archiveDir`（数据存档根目录）。填一次，之后每次采集都会在它下面新建 `run-<时间戳>/`。
   找不到配置入口时，直接让 Agent 设置：

   ```
   bidding_config(action: "set", archiveDir: "/mnt/nas/招标存档")
   bidding_config(action: "get")
   ```
2. **单次调用**：`bidding_crawl(archiveDir: "/mnt/nas/招标存档", ...)`；也可以用旧参数 `outDir`，两者都给时 `archiveDir` 优先。

```yaml
archiveDir: /mnt/nas/招标存档
```

`bidding_backup` 的 `sourceDir` 可以省略——默认备份 `archiveDir` 下最近一次运行。

NAS 路径**不写死在插件里**：每次调用 `bidding_crawl` 时用 `backupDir` 传入，或用 `bidding_backup` 指定 `sourceDir` / `destDir`。路径必须是本机已挂载的目录（SMB/NFS/WebDAV 挂载点均可）。

## 覆盖范围

内置 **33 个站点**：31 个省级平台 + 全国公共资源交易平台 + 中国政府采购网。上一轮探测 **28 个可用**（见 [docs/COVERAGE.md](docs/COVERAGE.md)，由 `bidding_probe` 实测生成）；改为只采中标后，没有可发现中标频道的站点会返回 0 条，以当前 `bidding_probe` 结果为准。

- 静态 CMS（北京、山西、上海、安徽、山东、西藏、ccgp 等）直接 HTTP 解析；
- 单页应用（江苏、浙江、福建、天津、河北、黑龙江、海南、重庆、四川、陕西、新疆等）由内置 Chromium 渲染后解析，不依赖逆向接口；
- 暂不可用并已如实标注原因：甘肃（瑞数动态防护 412）、云南（SPA 列表接口未公开）、湖南/广东（需业务参数或签名）、广西（Chromium 安全策略拦截）。

新增或修复站点只需改 `src/sites.data.json`（支持 `list.mode=path|query`、`detailPattern`、`render`），不必改代码；`node scripts/probe-all.mjs` 可重新体检。

## 内存与进程

- 一次运行只启动**一个** Chromium（约 12–15 个进程、1.2–1.5 GB RSS），所有列表/详情共用一个标签页，跑完即回收；不会随公告条数增长。
- 插件内部对浏览器加了互斥锁，多个采集任务会排队，不会叠加多个 Chromium。
- 内存紧张或只抓静态站时，传 `pdf: false, screenshot: false` 可完全不启动 Chromium。
- 修改插件代码或 `sites.data.json` 后需要**重启 DSH** 才会加载新模块（数据文件例外，按调用时读取）。

## 发布新版本

插件源码与索引现在同一个仓库（`DSH_Plugins`），发版顺序：

```sh
# 1. 在 dsh-bidding-archive/ 里改代码，提升 package.json 的 version
cd dsh-bidding-archive
git add . && git commit -m "release: v1.0.2" && git push

# 2. 用刚推上去的 commit 生成索引（带 path:/dsh-bidding-archive）
node scripts/build-index.mjs --commit "$(git rev-parse HEAD)" \
  --repo-url https://github.com/zhangtao1215/DSH_Plugins \
  --repo-dir dsh-bidding-archive --out-dir .

# 3. 在仓库根目录汇总并推送
cd .. && node scripts/aggregate.mjs
git add . && git commit -m "release: v1.0.2" && git push
```

校验：

```sh
ELECTRON_RUN_AS_NODE=1 DSH_INSTALL_DIR="$DSH_INSTALL_DIR" "$DSH_NODE_EXECUTABLE" \
  dsh-bidding-archive/scripts/validate-index.mjs \
  "https://raw.githubusercontent.com/zhangtao1215/DSH_Plugins/main/dsh-bidding-archive/index.json" \
  dsh-bidding-archive/index.json
```

## 发布到 GitHub

本目录已经是一个可直接推送的插件仓库（`package.json` + `cordis.patch.yml` + `src/` + `docs/` + `locale/` + `icon.svg`）：

```sh
git init && git add . && git commit -m "dsh-bidding-archive 1.0.0"
git remote add origin git@github.com:<你的用户名>/dsh-bidding-archive.git
git push -u origin main
```

别人安装的三种方式：

```sh
dsh plugin add github:<你的用户名>/dsh-bidding-archive
# 或克隆后：Plugins → Add plugin → 选择该目录
# 或发布 npm：npm publish（包名需未被占用）后 dsh plugin add dsh-bidding-archive
```

安装后**重启 DSH**，新开会话即可看到 6 个 `bidding_*` 工具。

## 开发与自检

```sh
node scripts/selftest.mjs              # 单元自检（HTML/日期/XLSX/SQLite/备份/Chromium PDF）
node scripts/probe-browser.mjs <URL>   # 用内置浏览器渲染任意列表页，查看可解析条目
node scripts/merge-research.mjs <research目录>  # 重新生成 src/sites.data.json
```

## 合规与边界

- 只抓取**公开可访问**的公告页面，不绕过登录、验证码或付费墙；遇到这类站点会如实报告失败。
- 默认 1.2 秒请求间隔，请勿把并发/间隔调到对目标站点造成压力的程度。
- 公告内容的著作权归原发布单位；存档供检索、留证与内部研究使用，转载需遵守原站点条款。
- 政府站点经常改版、限流、夜间维护；`bidding_probe` 是判断“站点还能不能用”的入口。

## License

MIT
