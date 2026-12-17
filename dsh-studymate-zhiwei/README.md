# StudyMate 转知微课程（dsh-studymate-zhiwei）

把一门 StudyMate 课程自动转成知微（zhiwei）里的**课程类文章**：用户指定知微的板块、栏目、专题，插件把每个 StudyMate 学习节点做成该课程下的一章——一章含 1 篇学习文章 + 自动生成的章节测验。文章开头带 StudyMate 学习进度卡；章节测验由当前 DSH 的模型按章节学习内容出题，要求覆盖章节的关键概念和正文小节，并给出答案与解析。

## 怎么用

安装后，在对话里调用工具 `studymate_to_zhiwei`，需要提供：

| 输入 | 说明 |
| --- | --- |
| `course` | StudyMate 课程名：`subject.yaml` 的 `name`，或科目 slug / 目录名，例如 `微服务设计`、`microservices-design`。 |
| `section` | 知微板块。课程类文章目前只支持「行远自迩」板块，可填 `books` 或 `行远自迩`。 |
| `category` | 知微栏目：栏目名或 slug，例如 `架构成长` / `20261126-67f7c9`；必须属于所选板块。 |
| `topic` | 知微专题（课程）名：已存在则写入该专题；不存在则在所选栏目下自动新建专题并开启课程。 |

可选参数：

- `dryRun: true`：只在事务里算一遍再回滚，预览会产生哪些章、课时和题目；不上传图片。
- `publish: false`：新课时存为草稿（默认 `true`，直接发布）；已有课时保持原状态。

例：

> 用 studymate_to_zhiwei 把 StudyMate 课程「微服务设计」同步到知微：板块「行远自迩」、栏目「架构成长」、专题「微服务设计」，先 dryRun 预览。

## 写入知微的内容

每个 StudyMate 节点（`curriculum.yaml` 的 `nodes`，按大纲顺序）：

1. **一章**，章名 = 节点标题。
2. **一篇课时文章**：
   - `**本节目标**`；
   - `## 学习进度` 进度卡：节点状态（未开始 / 学习中 / 已学完，运行期状态取 `progress.yaml`，没有则取大纲快照）、作答次数/答对次数/最近作答时间（来自 `attempts/`）、StudyMate 来源与同步时间；
   - 课件正文（`:::` 指令转成知微可渲染的 Markdown，见下）；
   - `## 自测与思考`：开放题、预测验证题、交付物题与参考答案/判分要点；
   - `## 本章测验解析（做完章节测验再看）`：章节测验全部题的答案与解析。
3. **章节测验**：本次自动生成的覆盖题优先写入（题干、4 个选项、正确答案），再由 StudyMate 原有的客观题补足剩余位置；每章最多 10 题（知微上限）。未进入章节测验的 StudyMate 原题仍会出现在文章的「StudyMate 自测题」区，带选项、答案和解析。

## 自动出题与内容覆盖

**每章都会自动生成章节测验题**，无论 StudyMate 是否已有题库：

- 模型会拿到章节标题、目标、课件正文、关键概念（`concepts`）、正文小节标题和已有题目，生成四选一单选题，并附带答案下标、答案解析和 `covers`（覆盖了哪些要点）。
- 出题要求明确覆盖 `coverageTargets`（优先用大纲的 `concepts`，没有时用正文小节）里的每个要点；模型可以为每个要点生成题，也可以一题覆盖多个要点。
- 生成后会逐条校验覆盖情况：若仍有要点没被覆盖，插件会在知微每章 10 题的上限内再请求一轮补题；仍缺的要点会写进工具结果的提醒。
- 题目会校验：正好 4 个不重复选项、正确答案下标合法、长度在知微上限内；不合格会重试一次，仍失败则整次同步不写入知微。
- 自动题量与章节的概念数、小节数相关：最少 3 道、最多 8 道，并受「10 - 已有客观题数」约束；`questionCount` 可设下限（0 = 自动）。
- StudyMate 原有客观题会尽量补入章节测验的剩余位置；不足 4 个选项的会补“以上都不对”等干扰项凑足 4 个。全部原题（含未进入测验的）都写在文章「StudyMate 自测题」区；开放题、预测验证题、交付物题写在「自测与思考」区。

> 调用自动出题会把章节学习内容发给为当前 DSH 配置的模型 provider。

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

- 课程按「栏目 + 专题名」匹配；不存在则新建并设为课程。章按章名匹配；课时先按 `external_id`、再按章内标题匹配。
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
| `zhiweiBaseUrl` | `http://127.0.0.1:3000` | 实际请求的知微服务地址，用于读取栏目和写入课程。 |
| `zhiweiPublicUrl` | 空 | 结果里课程页链接用的对外地址；留空用 `zhiweiBaseUrl`。 |
| `personalwebDir` | 空 | 留空用 `ZHIWEI_PERSONALWEB_DIR`，再退回 `~/PrivateProject/PersonalWeb`；用于本地回退脚本。 |
| `zhiweiApiTokenFile` | 空 | 完整 API Token 文件；留空读 `PersonalWeb/.env.local`。 |
| `nodePath` | 空 | 运行本地回退脚本的 node；自动寻找。 |
| `questionCount` | `0` | 每章自动生成题量的下限；0 = 自动（至少 3、最多 8，且不超过知微每章 10 题上限减去已有题）。 |
| `llmProvider` / `llmModel` | 空 | 自动出题的模型；留空自动选（优先 deepseek、flash 一类）。 |
| `httpTimeoutMs` | `30000` | 单次知微 HTTP 请求超时。 |

## 前提与限制

- StudyMate 工作区存在且科目有 `curriculum.yaml`、`lessons/`；缺课件或题库的节点会用大纲字段/自动出题兜底并给出提醒。
- 知微课程类文章只能在 **books（行远自迩）** 板块。章名上限 60 字，题干上限 500 字、选项上限 200 字；超长会截断并提醒。
- 目标专题不存在会自动创建；已存在的普通专题会开启课程开关。
- 知微的章节测验不支持解析字段，所以自动题的解析放在文章末尾，原题解析放在「StudyMate 自测题」；开放题只出现在文章里。
- 不做双向同步：知微里产生的学习进度不会写回 StudyMate；进度卡是同步时点的 StudyMate 快照。
- 只新增/更新本次请求的章节课时，不负责删除课程、章节或学员进度。
- SVG 图不能自动转成位图；`::: figure` 的位图会走知微上传。
- 自动出题每次同步都会重新调用模型；题量大时耗时和 token 消耗会相应增加。

## 安装

在 DSH 的 **Plugins → Add plugin** 选择本目录，或用 `plugin_manager` 的 `install_bundle` 指向该本地目录。安装后工具名为 `studymate_to_zhiwei`，新开会话即可用。

## 目录

```
index.js         插件入口、Config、工具定义与结果摘要
src/studymate.js 读取 StudyMate 科目、大纲、课件、题库、进度与作答
src/convert.js   课件指令 → 知微 Markdown、进度卡、开放题与解析
src/questions.js 调 Host LLM 自动出题、覆盖校验与补题
src/zhiwei.js    板块/栏目/专题解析、知微 HTTP 客户端、本地回退脚本
src/sync.js      两阶段编排：先准备全部内容，再一次性写入
src/yaml.js      读取 StudyMate YAML 所需的最小解析器（无 npm 依赖）
```
