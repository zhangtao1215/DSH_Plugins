import path from 'node:path';
import { buildArticleMarkdown, convertLessonBody } from './convert.js';
import { generateQuestions, resolveQuestionModel } from './questions.js';
import {
  loadSubjectByName,
  normalizeQuiz,
  resolveWorkspace,
} from './studymate.js';
import {
  parseZhiweiLink,
  resolveApiToken,
  resolvePersonalwebDir,
  resolveZhiweiTarget,
  syncCourseWithFallback,
  ZhiweiClient,
} from './zhiwei.js';

function clampText(value, max) {
  const text = String(value ?? '').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function toZhiweiQuestion(question, warnings, chapterName) {
  let options = question.opts.map((option) => String(option).trim()).filter(Boolean);
  let answer = question.ans;
  if (answer < 0 || answer >= options.length) {
    throw new Error(`章节「${chapterName}」的题目答案下标无效：${question.q.slice(0, 30)}`);
  }
  if (options.length > 4) {
    const correct = options[answer];
    const others = options.filter((_, index) => index !== answer).slice(0, 3);
    options = [correct, ...others];
    answer = 0;
    warnings.push(`章节「${chapterName}」一道题超过 4 个选项，已保留正确答案和前三个干扰项`);
  }
  const fillers = ['以上都不对', '以上说法都不正确', '无法判断', '与本节内容无关'];
  let fillerIndex = 0;
  while (options.length < 4) {
    const filler = fillers[fillerIndex] ?? `其他选项 ${options.length + 1}`;
    fillerIndex += 1;
    if (!options.includes(filler)) {
      options.push(filler);
    }
  }
  const stem = clampText(question.q, 500);
  if (stem !== question.q.trim()) {
    warnings.push(`章节「${chapterName}」一道题的题干超过 500 字，已截断`);
  }
  const normalizedOptions = options.slice(0, 4).map((option, index) => {
    const clean = clampText(option, 200) || `选项 ${index + 1}`;
    if (clean !== option) {
      warnings.push(`章节「${chapterName}」一道题的选项超过 200 字，已截断`);
    }
    return clean;
  });
  return { stem, options: normalizedOptions, correct_index: answer };
}

function summarizeProgress(nodes) {
  const summary = { 未开始: 0, 学习中: 0, 已学完: 0 };
  for (const node of nodes) {
    summary[node.status] = (summary[node.status] ?? 0) + 1;
  }
  return summary;
}

/**
 * Convert one StudyMate subject into zhiwei course chapters and sync it.
 * Everything that can fail (reading, conversion, LLM question generation) is
 * prepared before the zhiwei write, so a failure leaves the site untouched.
 */
export async function syncStudyMateCourse({ ctx, config = {}, args = {} }) {
  const courseName = String(args.course ?? '').trim();
  if (courseName === '') {
    throw new Error('需要提供 StudyMate 课程名');
  }
  const zhiweiUrl = String(args.zhiweiUrl ?? '').trim();
  if (zhiweiUrl === '') {
    throw new Error('需要提供知微课程写入链接');
  }
  const dryRun = args.dryRun === true;
  const publish = args.publish !== false;
  const warnings = [];
  const generatedChapters = [];

  const workspace = resolveWorkspace(config.studymateWorkspace);
  const subject = await loadSubjectByName(workspace, courseName);
  warnings.push(...subject.warnings);

  const link = parseZhiweiLink(zhiweiUrl);
  const personalwebDir = resolvePersonalwebDir(config);
  let token = '';
  let tokenProblem = null;
  try {
    token = await resolveApiToken(config);
  } catch (error) {
    tokenProblem = error;
  }

  const baseUrl = String(config.zhiweiBaseUrl ?? '').trim() || 'http://127.0.0.1:3000';
  const client = new ZhiweiClient({
    baseUrl,
    token,
    timeoutMs: Math.max(1_000, Number(config.httpTimeoutMs) || 30_000),
  });
  const target = await resolveZhiweiTarget(client, link, subject.name);

  let llm = null;
  let llmModel = null;
  async function ensureModel() {
    if (!llmModel) {
      llm = ctx?.get?.('llm') ?? null;
      let preferred = null;
      try {
        preferred = ctx?.get?.('agentDefaultModel')?.currentSelection?.() ?? null;
      } catch {
        preferred = null;
      }
      llmModel = await resolveQuestionModel(llm, config, preferred);
    }
    return llmModel;
  }

  async function uploadImage({ bytes, filename, mime }) {
    if (dryRun) {
      throw new Error('预览模式不上传图片');
    }
    if (!token) {
      throw new Error(tokenProblem?.message ?? '没有知微 API Token');
    }
    return client.uploadImage({ bytes, filename, mime });
  }

  const payloadChapters = [];
  const chapterSummaries = [];
  const now = new Date();

  for (const node of subject.nodes) {
    const title = node.title;
    if (title.length > 60) {
      throw new Error(`节点「${title}」的标题超过知微章名 60 字上限`);
    }
    const quiz = normalizeQuiz(node.quiz);
    warnings.push(...quiz.warnings.map((item) => `${node.title}：${item}`));

    const conversion = node.lesson
      ? await convertLessonBody(node.lesson.body, {
          lessonDir: path.dirname(node.lesson.path),
          uploadImage,
          dryRun,
        })
      : { markdown: '', warnings: [] };
    warnings.push(...conversion.warnings.map((item) => `${node.title}：${item}`));
    if (!node.lesson) {
      warnings.push(`节点「${node.title}」没有课件文件，文章已按大纲字段生成`);
    }

    let objectives = quiz.objectives.slice();
    let generated = false;
    if (objectives.length === 0) {
      const model = await ensureModel();
      generated = true;
      generatedChapters.push(node.title);
      objectives = await generateQuestions({
        llm,
        provider: model.provider,
        model: model.model,
        node,
        count: Number(config.questionCount) || 3,
      });
    }

    const quizQuestions = objectives
      .slice(0, 10)
      .map((question) => toZhiweiQuestion(question, warnings, node.title));
    if (objectives.length > 10) {
      warnings.push(`章节「${node.title}」超过 10 道客观题，多出的只放在文章解析里`);
    }

    const enrichedNode = {
      ...node,
      objectiveQuestions: objectives,
      openQuestions: quiz.open,
    };
    const article = await buildArticleMarkdown({
      subject: { name: subject.name },
      node: enrichedNode,
      conversion,
      now,
    });

    const tags = [...new Set([clampText(subject.name, 30), 'StudyMate'])].filter(Boolean);
    const externalId = `studymate:${subject.slug}:${node.id}`.slice(0, 200);
    payloadChapters.push({
      name: title,
      questions: quizQuestions,
      lessons: [
        {
          title,
          content_md: article.markdown,
          summary: article.summary,
          tags,
          ...(publish ? { status: 'published' } : {}),
          lesson_order: 0,
          external_id: externalId,
        },
      ],
    });
    chapterSummaries.push({
      name: title,
      status: node.status,
      progressSource: node.progressStatusSource,
      chapterQuestions: quizQuestions.length,
      generatedQuestions: generated,
      openQuestions: quiz.open.length,
      bodyFromCurriculum: !node.lesson,
      action: 'pending',
      lessonId: 0,
    });
  }

  const payload = {
    category: target.category.slug,
    course: target.courseName,
    description: subject.goal || undefined,
    dry_run: dryRun,
    chapters: payloadChapters,
  };

  let sync;
  try {
    sync = await syncCourseWithFallback({ client, payload, personalwebDir, config });
  } catch (error) {
    if (tokenProblem && !token) {
      throw new Error(`${error.message}（${tokenProblem.message}）`);
    }
    throw error;
  }

  const result = sync.result;
  const resultChapters = Array.isArray(result?.chapters) ? result.chapters : [];
  resultChapters.forEach((chapter, index) => {
    const summary = chapterSummaries[index];
    if (!summary) {
      return;
    }
    const lesson = chapter.lessons?.[0];
    summary.action = lesson?.created ? 'created' : lesson?.updated ? 'updated' : 'unchanged';
    summary.lessonId = lesson?.id ?? 0;
  });

  let learnUrl = '';
  try {
    if (!(result.dryRun && result.topicCreated)) {
      learnUrl = `${new URL(zhiweiUrl).origin}/learn/${result.topic.id}`;
    }
  } catch {
    learnUrl = '';
  }

  return {
    ok: true,
    dryRun: result.dryRun === true,
    course: {
      studyMate: { name: subject.name, slug: subject.slug, workspace, nodes: subject.nodes.length },
      zhiwei: {
        category: {
          id: target.category.id,
          slug: target.category.slug,
          name: target.category.name,
          section: target.category.section,
        },
        topic: {
          id: result.topic.id,
          name: result.topic.name,
          created: result.topicCreated === true,
          wasExisting: result.topicCreated !== true,
        },
        learnUrl,
        transport: sync.transport,
        baseUrl: client.baseUrl,
      },
    },
    write: {
      chapters: resultChapters.length,
      chaptersCreated: result.counts?.chaptersCreated ?? 0,
      chaptersExisting: result.counts?.chaptersExisting ?? 0,
      lessonsCreated: result.counts?.lessonsCreated ?? 0,
      lessonsUpdated: result.counts?.lessonsUpdated ?? 0,
      lessonsUnchanged: result.counts?.lessonsUnchanged ?? 0,
      questionsCreated: result.counts?.questionsCreated ?? 0,
      questionsUpdated: result.counts?.questionsUpdated ?? 0,
      questionsDeleted: result.counts?.questionsDeleted ?? 0,
      published: publish,
    },
    progress: summarizeProgress(subject.nodes),
    generatedQuestionChapters: generatedChapters,
    chapters: chapterSummaries,
    warnings,
    notes: [
      '每个 StudyMate 节点对应知微一章：1 篇课时文章 + 章节测验。',
      '文章开头带 StudyMate 进度卡；开放题与客观题解析写入文章，客观题同时进入知微章节测验。',
      token ? '已读取知微完整 API Token，用于写入课程内容。' : '未读取到知微完整 API Token，改走本机同步脚本。',
      sync.transport === 'cli'
        ? '知微 HTTP 增量接口尚未生效，本次通过 PersonalWeb 本地同步脚本写入。'
        : '已通过知微 HTTP 增量接口写入。',
    ],
  };
}
