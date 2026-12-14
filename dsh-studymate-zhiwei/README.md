# StudyMate 转知微课程（dsh-studymate-zhiwei）

把一门 StudyMate 课程自动转成知微（zhiwei）里对应的课程章节：**每个 StudyMate 学习节点写成知微的一章——一章含 1 篇学习文章 + 该章测验**。文章开头带 StudyMate 进度卡，题目带进知微；StudyMate 章节没有客观题时，用当前 DSH 的模型按章节内容自动出单选题。

## 怎么用

安装后，在对话里调用工具 `studymate_to_zhiwei`，只需要两个输入：

| 输入 | 说明 |
| --- | --- |
| `course` | StudyMate 课程名：`subject.yaml` 的 `name`，或科目 slug / 目录名，例如 `微服务设计`、`microservices-design`。 |
| `zhiweiUrl` | 知微课程写入链接。支持栏目学习页 `/books/<栏目slug>/learn`（如 `https://www.ct-prodm.com/books/20261126-67f7c9/learn`）、课程学习页 `/learn/<topicId>`、后台课程页 `/admin/courses/<topicId>`。 |

可选参数：

- `dryRun: true`：只在事务里算一遍再回滚，预览会产生哪些章节、课时和题目；不上传图片。
- `publish: false`：新课时存为草稿（默认 `true`，直接发布）；已有课时保持原状态。

例：

> 用 studymate_to_zhiwei 把 StudyMate 课程「微服务设计」同步到 `https://www.ct-prodm.com/books/20261126-67f7c9/learn`，先 dryRun 预览。

### 栏目链接与课程链接

- **栏目学习页**（`/books/<栏目slug>/learn`）：按 StudyMate 课程名（`subject.yaml` 的 `name`）在 books 板块该栏目里查找同名专题；没有就新建，有就复用。这是最常用的方式。
- **课程链接**（`/learn/<topicId>`、`/admin/courses/<topicId>`）：直接写入该专题；`course` 仍用于定位 StudyMate 课程，两边名称不必一致。

## 写入知微的内容

每个 StudyMate 节点（`curriculum.yaml` 的 `nodes`，按大纲顺序）：

1. 一章，章名 = 节点标题。
2. 一篇课时文章：
   - `**本节目标**`；
   - `## 学习进度` 进度卡：节点状态（未开始 / 学习中 / 已学完，运行期状态取 `progress.yaml`，没有则取大纲快照）、作答次数/答对次数/最近作答时间（来自 `attempts/`）、StudyMate 来源与同步时间；
   - 课件正文（`:::` 指令转成知微可渲染的 Markdown，见下）；
   - `## 自测与思考`：开放题、预测验证题、交付物题与参考答案/判分要点；
   - `## 本章测验解析（做完章节测验再看）`：客观题的答案与 `why` 解析。
3. 章节测验：StudyMate 的客观题（题干、4 个选项、正确答案），按锚点顺序写入；超过 10 题时前 10 题进知微测验，多出的只在文章解析里；不足 4 个选项的题会补“以上都不对”等干扰项凑足 4 个。

### 自动出题

节点没有题库、或题库里没有任何客观题时，插件把章节标题、目标与正文发给当前 DSH 的 LLM，要求生成 3 道（`questionCount` 可调）四选一单选题，带答案解析。生成的题同样进入知微章节测验，解析写进文章。生成结果会校验：必须正好 4 个不重复选项、正确答案下标合法、长度在知微上限内；不合格会重试一次，仍失败则整次同步不写入知微。

> 调用该能力会把章节学习内容发给为当前 DSH 配置的模型 provider。

### Markdown 转换

- `::: quiz`：删除（题目改由知微章节测验承载）。
- `::: practice <层级> | <标题>`：转成 `### <标题>`（无标题用层级）。
- `::: tip/warn/note <标题>`：转成引用块提示卡。
- `::: code <语言>`（含 `alt:` / `caption:`）：转成围栏代码块，`caption` 作斜体说明。
- `::: resources` / `::: related`：保留列表内容。
- `::: figure <相对路径>` + `alt:`/`caption:`：读取课件图片并上传到知微 `/api/v1/uploads`，改写成 `![alt](/uploads/...)` 与斜体说明（只支持 JPEG/PNG/WebP/GIF；预览模式不上传）。
- `::: svg`：知微的 Markdown 渲染不执行内联 SVG，插件保留为 `svg` 代码块并给出提醒；需要手动画图时可回到 StudyMate 或手动替换。
- 其他未识别指令：保留块内内容并在结果里提醒。

## 增量更新规则

同一次同步以 `studymate:<科目slug>:<节点id>` 作为课时的 `external_id`：

- 课程按「栏目 + 课程名」匹配；章按章名匹配；课时先按 `external_id`、再按章内标题匹配。
- 匹配到就更新文章内容、摘要、标签、状态、题目等；内容没变则不改 `updatedAt`。
- 已有课程里不属于本次请求的章和课时**不会删除**；某章请求里带了 `questions` 就整体同步该章测验（多余的旧题删除），不带则保留原测验。
- `external_id` 已被别的课程占用时报 409，避免把别人的课时抢过来。
- 增删改在一个事务里完成（`dryRun` 也跑同一套逻辑后回滚）。

## 权限与写入通道

- 插件需要本机**完整** API Token（不是只读草稿的 `AI_API_TOKEN`）：按顺序读 `ZHIWEI_API_TOKEN` 环境变量 → 配置项 `zhiweiApiTokenFile` → `PersonalWeb/.env.local` 的 `API_TOKEN=...`。Token 不会出现在工具结果或日志里。
- 首选走知微 HTTP 增量接口 `POST /api/v1/courses/sync`（需要 PersonalWeb 已加载该路由）。
- 如果正在运行的知微站点还没加载这个新接口（HTTP 404/405），插件自动改用 PersonalWeb 里的本地同步脚本 `scripts/course-sync.ts`（通过 tsx 在项目目录执行，使用同一套服务、校验与审计，直接写 SQLite）。这条回退仍会真实写入，只是不经过正在运行的 HTTP 进程。
- 站点端接口与脚本都只允许写入 books 板块的课程，使用完整 Token，并记录 `course.sync` 审计。

## 配置项

在插件管理器的配置页或 `cordis.patch.yml` 中：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `studymateWorkspace` | 空 | 留空读 `~/.dsh/studymate-config.yaml` 的 `workspace`，再退回 `~/StudyMate`。 |
| `zhiweiBaseUrl` | `http://127.0.0.1:3000` | 实际请求的知微服务地址；输入链接的域名只用于识别栏目/课程。 |
| `personalwebDir` | 空 | 留空用 `ZHIWEI_PERSONALWEB_DIR`，再退回 `~/PrivateProject/PersonalWeb`；用于本地回退脚本。 |
| `zhiweiApiTokenFile` | 空 | 完整 API Token 文件；留空读 `PersonalWeb/.env.local`。 |
| `nodePath` | 空 | 运行本地回退脚本的 node；自动寻找。 |
| `questionCount` | `3` | 无客观题时每章生成的单选题数（1–10）。 |
| `llmProvider` / `llmModel` | 空 | 自动出题的模型；留空自动选（优先 deepseek、flash 一类）。 |
| `httpTimeoutMs` | `30000` | 单次知微 HTTP 请求超时。 |

## 前提与限制

- StudyMate 工作区存在且科目有 `curriculum.yaml`、`lessons/`；缺课件或题库的节点会用大纲字段/自动出题兜底并给出提醒。
- 知微栏目必须在 **books（行远自迩）** 板块。章名上限 60 字，题干上限 500 字、选项上限 200 字；超长会截断并提醒。
- 知微的章节测验不支持解析字段，所以解析放在文章末尾；开放题只出现在文章里。
- 不做双向同步：知微里产生的学习进度不会写回 StudyMate；进度卡是同步时点的 StudyMate 快照。
- 只新增/更新本次请求的章节课时，不负责删除课程、章节或学员进度。
- SVG 图不能自动转成位图；`::: figure` 的位图会走知微上传。

## 安装

在 DSH 的 **Plugins → Add plugin** 选择本目录，或用 `plugin_manager` 的 `install_bundle` 指向该本地目录。安装后工具名为 `studymate_to_zhiwei`，新开会话即可用。

## 目录

```
index.js         插件入口、Config、工具定义与结果摘要
src/studymate.js 读取 StudyMate 科目、大纲、课件、题库、进度与作答
src/convert.js   课件指令 → 知微 Markdown、进度卡、开放题与解析
src/questions.js 调 Host LLM 自动出题与校验
src/zhiwei.js    链接解析、知微 HTTP 客户端、本地回退脚本
src/sync.js      两阶段编排：先准备全部内容，再一次性写入
src/yaml.js      读取 StudyMate YAML 所需的最小解析器（无 npm 依赖）
```
