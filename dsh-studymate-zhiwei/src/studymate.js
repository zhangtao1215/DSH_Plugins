import { readFile, readdir, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseYaml } from './yaml.js';

const OLD_STATUS_MAP = new Map([
  ['未开始', '未开始'],
  ['学习中', '学习中'],
  ['初步理解', '学习中'],
  ['能独立应用', '已学完'],
  ['需要复习', '已学完'],
  ['已通过项目验证', '已学完'],
  ['已学完', '已学完'],
]);

export function normalizeStatus(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  return OLD_STATUS_MAP.get(raw) ?? '未开始';
}

function expandHome(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim();
  if (trimmed === '~') {
    return homedir();
  }
  if (trimmed.startsWith('~/')) {
    return path.join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/** Workspace from config/argument, then ~/.dsh/studymate-config.yaml, then ~/StudyMate. */
export function resolveWorkspace(configValue) {
  const explicit = expandHome(configValue);
  if (explicit) {
    return explicit;
  }
  try {
    const raw = readFileSync(path.join(homedir(), '.dsh', 'studymate-config.yaml'), 'utf8');
    const json = JSON.parse(
      raw
        .split(/\r?\n/)
        .filter((line) => !line.trim().startsWith('#'))
        .join('\n'),
    );
    const workspace = expandHome(json?.workspace);
    if (workspace) {
      return workspace;
    }
  } catch {
    // No StudyMate config: fall through to the default workspace.
  }
  return path.join(homedir(), 'StudyMate');
}

async function readYamlFile(filePath) {
  const raw = await readFile(filePath, 'utf8');
  const value = parseYaml(raw);
  return value && typeof value === 'object' ? value : {};
}

/** All subjects in a StudyMate workspace, sorted by name. */
export async function listStudyMateSubjects(workspace) {
  const root = path.join(workspace, '.learning', 'subjects');
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    throw new Error(`找不到 StudyMate 学习工作区或科目目录：${root}`);
  }
  const subjects = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const dir = path.join(root, entry.name);
    let subject = {};
    try {
      subject = await readYamlFile(path.join(dir, 'subject.yaml'));
    } catch {
      subject = {};
    }
    const name = typeof subject.name === 'string' && subject.name.trim() !== ''
      ? subject.name.trim()
      : entry.name;
    const slug = typeof subject.slug === 'string' && subject.slug.trim() !== ''
      ? subject.slug.trim()
      : entry.name;
    subjects.push({ dir, dirName: entry.name, name, slug, subject });
  }
  return subjects.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
}

/** Resolve the course argument by exact name/slug, then by a unique fuzzy match. */
export async function findStudyMateSubject(workspace, courseName) {
  const wanted = String(courseName ?? '').trim();
  if (wanted === '') {
    throw new Error('需要提供 StudyMate 课程名');
  }
  const subjects = await listStudyMateSubjects(workspace);
  if (subjects.length === 0) {
    throw new Error(`StudyMate 工作区里没有科目：${path.join(workspace, '.learning', 'subjects')}`);
  }
  const lower = wanted.toLowerCase();
  const exact = subjects.filter(
    (item) =>
      item.name === wanted
      || item.slug.toLowerCase() === lower
      || item.dirName.toLowerCase() === lower,
  );
  if (exact.length === 1) {
    return exact[0];
  }
  const fuzzy = subjects.filter(
    (item) =>
      item.name.includes(wanted)
      || wanted.includes(item.name)
      || item.slug.toLowerCase().includes(lower)
      || item.dirName.toLowerCase().includes(lower),
  );
  if (fuzzy.length === 1) {
    return fuzzy[0];
  }
  const names = subjects.map((item) => `${item.name}（${item.slug}）`).join('、');
  if (exact.length > 1 || fuzzy.length > 1) {
    throw new Error(`StudyMate 课程名「${wanted}」不唯一，可选：${names}`);
  }
  throw new Error(`StudyMate 工作区里找不到课程「${wanted}」，可选：${names}`);
}

function parseLessonFrontMatter(raw, fallbackTitle) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw);
  if (!match) {
    return { title: fallbackTitle, goal: '', body: raw };
  }
  let meta = {};
  try {
    meta = parseYaml(match[1]) ?? {};
  } catch {
    meta = {};
  }
  return {
    title: typeof meta.title === 'string' && meta.title.trim() !== '' ? meta.title.trim() : fallbackTitle,
    goal: typeof meta.goal === 'string' ? meta.goal.trim() : '',
    body: raw.slice(match[0].length),
  };
}

function inferQuestionKind(question) {
  if (typeof question.kind === 'string' && question.kind.trim() !== '') {
    return question.kind.trim();
  }
  if (Array.isArray(question.opts) || Number.isInteger(question.ans)) {
    return '客观题';
  }
  if (typeof question.预测 === 'string' || typeof question.比对 === 'string') {
    return '预测验证';
  }
  if (typeof question.交付物 === 'string' || typeof question.证据 === 'string') {
    return '交付物';
  }
  return '开放题';
}

/**
 * Split a StudyMate quiz anchor map into objective questions (for the zhiwei
 * chapter quiz) and everything else (rendered inside the lesson article).
 */
export function normalizeQuiz(quiz) {
  const objectives = [];
  const open = [];
  const warnings = [];
  if (!quiz || typeof quiz !== 'object') {
    return { objectives, open, warnings };
  }
  for (const [anchor, list] of Object.entries(quiz)) {
    if (!Array.isArray(list)) {
      continue;
    }
    for (const question of list) {
      if (!question || typeof question !== 'object') {
        continue;
      }
      const kind = inferQuestionKind(question);
      const q = typeof question.q === 'string' ? question.q.trim() : '';
      if (q === '') {
        warnings.push(`题库「${anchor}」有一道题缺少题面，已跳过`);
        continue;
      }
      if (kind === '客观题') {
        const opts = Array.isArray(question.opts)
          ? question.opts.map((option) => String(option).trim())
          : [];
        if (opts.length < 2 || !Number.isInteger(question.ans) || question.ans < 0 || question.ans >= opts.length) {
          warnings.push(`题库「${anchor}」的客观题选项或答案无效，已跳过：${q.slice(0, 30)}`);
          continue;
        }
        objectives.push({
          anchor,
          q,
          opts,
          ans: question.ans,
          why: typeof question.why === 'string' ? question.why.trim() : '',
        });
      } else {
        open.push({
          anchor,
          kind,
          q,
          answer: typeof question.answer === 'string' ? question.answer.trim() : '',
          criteria: typeof question.criteria === 'string' ? question.criteria.trim() : '',
          prediction: typeof question.预测 === 'string' ? question.预测.trim() : '',
          comparison: typeof question.比对 === 'string' ? question.比对.trim() : '',
          deliverable: typeof question.交付物 === 'string' ? question.交付物.trim() : '',
          evidence: typeof question.证据 === 'string' ? question.证据.trim() : '',
        });
      }
    }
  }
  return { objectives, open, warnings };
}

/** Summarize StudyMate attempt records into counts and the latest timestamp. */
export function summarizeAttempts(attempts) {
  const result = { total: 0, correct: 0, last: null };
  if (!attempts || typeof attempts !== 'object') {
    return result;
  }
  const questions = attempts['题'];
  if (!questions || typeof questions !== 'object') {
    return result;
  }
  for (const record of Object.values(questions)) {
    const history = record?.['作答历史'];
    if (!Array.isArray(history)) {
      continue;
    }
    for (const entry of history) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      result.total += 1;
      if (entry['对'] === true) {
        result.correct += 1;
      }
      if (typeof entry['时'] === 'string' && (result.last === null || entry['时'] > result.last)) {
        result.last = entry['时'];
      }
    }
  }
  return result;
}

async function listLessonFiles(lessonsDir) {
  const lessons = new Map();
  const quizzes = new Map();
  let entries = [];
  try {
    entries = await readdir(lessonsDir, { withFileTypes: true });
  } catch {
    return { lessons, quizzes };
  }
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const md = /^(\d{4})-(.+)\.md$/.exec(entry.name);
    if (md) {
      if (!lessons.has(md[2])) {
        lessons.set(md[2], path.join(lessonsDir, entry.name));
      }
      continue;
    }
    const quiz = /^(\d{4})-(.+)\.quiz\.json$/.exec(entry.name);
    if (quiz && !quizzes.has(quiz[2])) {
      quizzes.set(quiz[2], path.join(lessonsDir, entry.name));
    }
  }
  return { lessons, quizzes };
}

async function listAttemptFiles(subjectDir) {
  const attempts = new Map();
  let entries = [];
  try {
    entries = await readdir(path.join(subjectDir, 'attempts'), { withFileTypes: true });
  } catch {
    return attempts;
  }
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const match = /^(\d{4})-(.+)\.json$/.exec(entry.name);
    if (match && !attempts.has(match[2])) {
      attempts.set(match[2], path.join(subjectDir, 'attempts', entry.name));
    }
  }
  return attempts;
}

/**
 * Read one subject completely: metadata, ordered curriculum nodes (with the
 * progress override), lesson markdown, quiz bank and attempt summary.
 */
export async function loadStudyMateSubject(workspace, subjectEntry) {
  const dir = subjectEntry.dir;
  const subject = subjectEntry.subject;
  const curriculum = await readYamlFile(path.join(dir, 'curriculum.yaml'));
  const progress = await readYamlFile(path.join(dir, 'progress.yaml'));
  const progressNodes = progress && typeof progress.nodes === 'object' && progress.nodes !== null
    ? progress.nodes
    : {};
  const { lessons, quizzes } = await listLessonFiles(path.join(dir, 'lessons'));
  const attempts = await listAttemptFiles(dir);

  const rawNodes = Array.isArray(curriculum.nodes) ? curriculum.nodes : [];
  if (rawNodes.length === 0) {
    throw new Error(`课程「${subjectEntry.name}」的 curriculum.yaml 里没有节点`);
  }
  const nodes = [];
  const warnings = [];
  for (const node of rawNodes) {
    if (!node || typeof node.id !== 'string' || node.id.trim() === '') {
      warnings.push('curriculum.yaml 里有一个节点缺少 id，已跳过');
      continue;
    }
    const id = node.id.trim();
    const title = typeof node.title === 'string' && node.title.trim() !== ''
      ? node.title.trim()
      : id;
    const lessonPath = lessons.get(id) ?? null;
    let lesson = null;
    if (lessonPath) {
      const raw = await readFile(lessonPath, 'utf8');
      const parsed = parseLessonFrontMatter(raw, title);
      lesson = { path: lessonPath, title: parsed.title, goal: parsed.goal, body: parsed.body };
    }
    let quiz = null;
    const quizPath = quizzes.get(id) ?? null;
    if (quizPath) {
      try {
        quiz = JSON.parse(await readFile(quizPath, 'utf8'));
      } catch (error) {
        warnings.push(`题库 ${path.basename(quizPath)} 不是合法 JSON：${error.message}`);
      }
    }
    let attemptData = null;
    const attemptPath = attempts.get(id) ?? null;
    if (attemptPath) {
      try {
        attemptData = JSON.parse(await readFile(attemptPath, 'utf8'));
      } catch (error) {
        warnings.push(`作答记录 ${path.basename(attemptPath)} 不是合法 JSON：${error.message}`);
      }
    }
    const progressStatus = progressNodes[id]?.status;
    nodes.push({
      id,
      title,
      kind: typeof node.kind === 'string' ? node.kind : '概念',
      objective: typeof node.objective === 'string' ? node.objective.trim() : '',
      problem: typeof node.problem === 'string' ? node.problem.trim() : '',
      prerequisites: Array.isArray(node.prerequisites) ? node.prerequisites.map(String) : [],
      concepts: Array.isArray(node.concepts) ? node.concepts.map(String) : [],
      pitfalls: Array.isArray(node.pitfalls) ? node.pitfalls.map(String) : [],
      realworld: typeof node.realworld === 'string' ? node.realworld.trim() : '',
      practice: typeof node.practice === 'string' ? node.practice.trim() : '',
      status: normalizeStatus(progressStatus ?? node.status),
      progressStatusSource: progressStatus !== undefined ? 'progress.yaml' : 'curriculum.yaml',
      lesson,
      quiz,
      attempts: attemptData,
      attemptSummary: summarizeAttempts(attemptData),
    });
  }

  return {
    workspace,
    dir,
    slug: subjectEntry.slug,
    name: subjectEntry.name,
    goal: typeof subject.goal === 'string' ? subject.goal : '',
    status: typeof subject.status === 'string' ? subject.status : '',
    nodes,
    warnings,
  };
}

export async function loadSubjectByName(workspace, courseName) {
  const entry = await findStudyMateSubject(workspace, courseName);
  return loadStudyMateSubject(workspace, entry);
}

export async function pathExists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}
