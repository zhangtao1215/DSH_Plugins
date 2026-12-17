import { readFile } from 'node:fs/promises';
import path from 'node:path';

function takeFields(lines) {
  const fields = {};
  let index = 0;
  while (index < lines.length) {
    const match = /^(alt|caption):\s*(.*)$/.exec(lines[index].trim());
    if (!match) {
      break;
    }
    fields[match[1]] = match[2].trim();
    index += 1;
  }
  return { fields, rest: lines.slice(index) };
}

function blockQuote(lines, title) {
  const out = ['', `> **${title}**`, '>'];
  for (const line of lines) {
    out.push(line.trim() === '' ? '>' : `> ${line}`);
  }
  out.push('');
  return out;
}

function fence(lines, lang) {
  return ['', `\`\`\`${lang || ''}`, ...lines, '```', ''];
}

const LABELS = { tip: '提示', warn: '注意', note: '备注' };

/**
 * Convert one StudyMate lesson body into plain zhiwei Markdown. StudyMate's
 * `:::` blocks are translated (quiz anchors are removed because the chapter
 * quiz carries them; figures are uploaded through `uploadImage`).
 */
export async function convertLessonBody(body, options = {}) {
  const { lessonDir = '', uploadImage = null, dryRun = false } = options;
  const warnings = [];
  const lines = String(body ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inFence = false;
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (inFence) {
      out.push(line);
      if (line.trim() === '```') {
        inFence = false;
      }
      index += 1;
      continue;
    }
    if (line.startsWith('```')) {
      out.push(line);
      inFence = true;
      index += 1;
      continue;
    }
    const directive = /^::: (\S+)(?:\s+(.*))?$/.exec(line);
    if (!directive) {
      if (line.trim().startsWith(':::')) {
        warnings.push(`未识别的指令行：${line.trim()}`);
        index += 1;
        continue;
      }
      out.push(line);
      index += 1;
      continue;
    }

    const name = directive[1];
    const rest = (directive[2] ?? '').trim();
    let end = index + 1;
    while (end < lines.length && lines[end].trim() !== ':::') {
      end += 1;
    }
    if (end >= lines.length) {
      warnings.push(`指令 ::: ${name} 没有闭合，已按原文保留`);
      out.push(line);
      index += 1;
      continue;
    }
    const content = lines.slice(index + 1, end);
    index = end + 1;

    if (name === 'quiz') {
      // Objective questions live in the zhiwei chapter quiz; open questions
      // are appended to the article by the caller.
      continue;
    }

    if (name === 'practice') {
      const bar = rest.indexOf('|');
      const level = bar >= 0 ? rest.slice(0, bar).trim() : rest;
      const title = bar >= 0 ? rest.slice(bar + 1).trim() : '';
      out.push('', `### ${title || level || '练习'}`, '', ...content, '');
      continue;
    }

    if (name === 'tip' || name === 'warn' || name === 'note') {
      out.push(...blockQuote(content, rest || LABELS[name]));
      continue;
    }

    if (name === 'figure') {
      const { fields } = takeFields(content);
      const alt = fields.alt || path.basename(rest) || '图示';
      const caption = fields.caption || '';
      const source = rest;
      let url = null;
      if (/^https?:\/\//.test(source)) {
        url = source;
      } else if (uploadImage && !dryRun) {
        const filePath = path.resolve(lessonDir, source);
        try {
          const bytes = await readFile(filePath);
          const filename = path.basename(filePath);
          const extension = path.extname(filename).toLowerCase();
          const mime =
            extension === '.png' ? 'image/png'
              : extension === '.webp' ? 'image/webp'
                : extension === '.gif' ? 'image/gif'
                  : 'image/jpeg';
          url = await uploadImage({ bytes, filename, mime });
        } catch (error) {
          warnings.push(`图片 ${source} 无法上传：${error.message}`);
        }
      } else if (dryRun) {
        warnings.push(`预览模式不写知微：图片 ${source} 未上传`);
      }
      if (url) {
        out.push('', `![${alt}](${url})`, ...(caption ? ['', `*${caption}*`] : []), '');
      } else {
        out.push('', `> 图示：${caption || alt}（原课件图片未转换）`, '');
      }
      continue;
    }

    if (name === 'svg') {
      const { fields, rest: bodyLines } = takeFields(content);
      const caption = fields.caption || fields.alt || '';
      warnings.push(`SVG 图${caption ? `「${caption}」` : ''}无法自动渲染，已保留为 svg 代码块`);
      out.push('', ...(caption ? [`*图示：${caption}*`, ''] : []), ...fence(bodyLines, 'svg'));
      continue;
    }

    if (name === 'code') {
      const lang = rest.split(/\s+/)[0] || '';
      const { fields, rest: bodyLines } = takeFields(content);
      out.push(...fence(bodyLines, lang));
      if (fields.caption) {
        out.push(`*${fields.caption}*`, '');
      }
      continue;
    }

    if (name === 'resources' || name === 'related') {
      out.push('', ...content, '');
      continue;
    }

    warnings.push(`未识别的指令 ::: ${name}，已保留块内内容`);
    out.push('', ...content, '');
  }

  const normalized = dropEmptyHeadings(
    out.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
  );
  return { markdown: normalized, warnings };
}

/**
 * Removing quiz anchors can leave a heading with nothing under it (for
 * example a closing "## 本讲自测"). Drop those empty headings; a heading
 * followed directly by a subheading keeps its role as a section label.
 */
function dropEmptyHeadings(markdown) {
  const lines = markdown.split('\n');
  const out = [];
  for (let index = 0; index < lines.length; index += 1) {
    const heading = /^(#{2,3})\s/.exec(lines[index]);
    if (!heading) {
      out.push(lines[index]);
      continue;
    }
    let next = index + 1;
    while (next < lines.length && lines[next].trim() === '') {
      next += 1;
    }
    if (next >= lines.length) {
      continue;
    }
    const nextHeading = /^(#{2,3})\s/.exec(lines[next]);
    if (nextHeading && nextHeading[1].length <= heading[1].length) {
      continue;
    }
    out.push(lines[index]);
  }
  return out.join('\n').trim();
}

function padDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value ?? '');
  }
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function renderProgressCard({ subjectName, node, now = new Date() }) {
  const attempts = node.attemptSummary ?? { total: 0, correct: 0, last: null };
  const attemptText =
    attempts.total === 0
      ? '尚无作答记录'
      : `共 ${attempts.total} 次作答，答对 ${attempts.correct} 次${
          attempts.last ? `，最近 ${padDateTime(attempts.last)}` : ''
        }`;
  return [
    '## 学习进度',
    '',
    '| 项目 | 内容 |',
    '| --- | --- |',
    `| 当前状态 | ${node.status} |`,
    `| 作答记录 | ${attemptText} |`,
    `| 来源 | StudyMate · ${subjectName} · ${node.id} |`,
    `| 同步时间 | ${padDateTime(now)} |`,
  ].join('\n');
}

export function renderSourceQuestions(objectives) {
  if (!Array.isArray(objectives) || objectives.length === 0) {
    return '';
  }
  const parts = ['## StudyMate 自测题', ''];
  objectives.forEach((question, index) => {
    parts.push(`**${index + 1}. ${question.q}**`, '');
    question.opts.forEach((option, optionIndex) => {
      parts.push(`- ${String.fromCharCode(65 + optionIndex)}. ${option}`);
    });
    parts.push('');
    const answer = question.opts[question.ans] ?? '';
    parts.push(`**答案**：${String.fromCharCode(65 + question.ans)}. ${answer}`, '');
    if (question.why) {
      parts.push(`**解析**：${question.why}`, '');
    }
  });
  return parts.join('\n').trim();
}

export function renderOpenQuestions(openQuestions) {
  if (!Array.isArray(openQuestions) || openQuestions.length === 0) {
    return '';
  }
  const parts = ['## 自测与思考', ''];
  openQuestions.forEach((question, index) => {
    parts.push(`**${index + 1}. ${question.q}**`, '');
    if (question.kind === '预测验证') {
      if (question.prediction) parts.push(`**预测**：${question.prediction}`, '');
      if (question.comparison) parts.push(`**比对**：${question.comparison}`, '');
    } else if (question.kind === '交付物') {
      if (question.deliverable) parts.push(`**交付物**：${question.deliverable}`, '');
      if (question.evidence) parts.push(`**证据**：${question.evidence}`, '');
    } else {
      if (question.answer) parts.push(`**参考答案**：${question.answer}`, '');
    }
    if (question.criteria) parts.push(`**判分要点**：${question.criteria}`, '');
  });
  return parts.join('\n').trim();
}

export function renderObjectiveExplanations(objectives) {
  const explained = (objectives ?? []).filter((question) => question.why);
  if (explained.length === 0) {
    return '';
  }
  const parts = ['## 本章测验解析（做完章节测验再看）', ''];
  explained.forEach((question, index) => {
    const answer = question.opts[question.ans] ?? '';
    parts.push(
      `**${index + 1}. ${question.q}**`,
      '',
      `答案：${answer}。${question.why}`,
      '',
    );
  });
  return parts.join('\n').trim();
}

function synthesizeBody(node) {
  const parts = [];
  if (node.objective) {
    parts.push('## 本节目标', '', node.objective, '');
  }
  if (node.problem) {
    parts.push('## 核心问题', '', node.problem, '');
  }
  if (node.concepts.length > 0) {
    parts.push('## 关键概念', '', ...node.concepts.map((item) => `- ${item}`), '');
  }
  if (node.pitfalls.length > 0) {
    parts.push('## 常见误区', '', ...node.pitfalls.map((item) => `- ${item}`), '');
  }
  if (node.practice) {
    parts.push('## 实践', '', node.practice, '');
  }
  return parts.join('\n').trim();
}

/**
 * Build one lesson article: goal, StudyMate progress card, lesson body, open
 * self-check questions and the objective-question explanations.
 */
export async function buildArticleMarkdown({ subject, node, conversion, now = new Date() }) {
  const goal = node.lesson?.goal || node.objective || '';
  const card = renderProgressCard({ subjectName: subject.name, node, now });
  const body = node.lesson
    ? conversion.markdown
    : synthesizeBody(node);
  const sourceQuestions = renderSourceQuestions(node.sourceObjectives);
  const open = renderOpenQuestions(node.openQuestions);
  const explanations = renderObjectiveExplanations(node.generatedQuestions);

  const parts = [];
  if (goal) {
    parts.push(`**本节目标**：${goal}`, '');
  }
  parts.push(card, '');
  if (body) {
    parts.push(body, '');
  }
  if (sourceQuestions) {
    parts.push(sourceQuestions, '');
  }
  if (open) {
    parts.push(open, '');
  }
  if (explanations) {
    parts.push(explanations, '');
  }
  return {
    title: node.lesson?.title || node.title,
    summary: node.objective || goal,
    markdown: parts.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    goal,
  };
}
