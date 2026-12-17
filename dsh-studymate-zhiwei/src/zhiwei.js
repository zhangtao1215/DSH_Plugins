import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export class ZhiweiError extends Error {
  constructor(message, { status = 0, code = '' } = {}) {
    super(message);
    this.name = 'ZhiweiError';
    this.status = status;
    this.code = code;
  }
}

export function expandHome(value) {
  const text = String(value ?? '').trim();
  if (text === '~') {
    return homedir();
  }
  if (text.startsWith('~/')) {
    return path.join(homedir(), text.slice(2));
  }
  return text;
}

export function resolvePersonalwebDir(config = {}) {
  const configured = expandHome(config.personalwebDir);
  if (configured) {
    return configured;
  }
  const env = expandHome(process.env.ZHIWEI_PERSONALWEB_DIR);
  if (env) {
    return env;
  }
  return path.join(homedir(), 'PrivateProject', 'PersonalWeb');
}

/**
 * Full API token (not the draft-only AI token): env, then the configured
 * token file, then API_TOKEN in the PersonalWeb .env.local. Never echoed.
 */
export async function resolveApiToken(config = {}) {
  const fromEnv = String(process.env.ZHIWEI_API_TOKEN ?? '').trim();
  if (fromEnv) {
    return fromEnv;
  }
  const tokenFile = expandHome(config.zhiweiApiTokenFile);
  if (tokenFile) {
    try {
      const token = (await readFile(tokenFile, 'utf8')).trim();
      if (token) {
        return token;
      }
    } catch {
      throw new Error(`无法读取知微 API Token 文件：${tokenFile}`);
    }
  }
  const dir = resolvePersonalwebDir(config);
  try {
    const raw = await readFile(path.join(dir, '.env.local'), 'utf8');
    const line = raw.split(/\r?\n/).find((item) => item.startsWith('API_TOKEN='));
    if (line) {
      const value = line.slice('API_TOKEN='.length).trim().replace(/^['"]|['"]$/g, '');
      if (value) {
        return value;
      }
    }
  } catch {
    // No .env.local: report the combined message below.
  }
  throw new Error(
    '找不到知微完整 API Token：请设置环境变量 ZHIWEI_API_TOKEN，或在插件配置填写 zhiweiApiTokenFile，或确认 '
      + `${dir}/.env.local 里有 API_TOKEN=...`,
  );
}

export class ZhiweiClient {
  constructor({ baseUrl, token = '', timeoutMs = 30_000 }) {
    let parsed;
    try {
      parsed = new URL(String(baseUrl ?? '').trim());
    } catch {
      throw new Error('zhiweiBaseUrl 不是合法的地址');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('zhiweiBaseUrl 只支持 http:// 或 https://');
    }
    this.baseUrl = parsed.origin;
    this.token = token;
    this.timeoutMs = timeoutMs;
  }

  headers(extra = {}) {
    const headers = { accept: 'application/json', ...extra };
    if (this.token) {
      headers.authorization = `Bearer ${this.token}`;
    }
    return headers;
  }

  async request(method, pathname, { body, timeoutMs, raw = false } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? this.timeoutMs);
    let response;
    try {
      const headers = this.headers(body === undefined || body instanceof FormData ? {} : { 'content-type': 'application/json' });
      response = await fetch(`${this.baseUrl}${pathname}`, {
        method,
        headers,
        body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new ZhiweiError(`知微请求超时：${method} ${pathname}`);
      }
      throw new ZhiweiError(`无法连接知微服务 ${this.baseUrl}：${error.message}`);
    } finally {
      clearTimeout(timer);
    }
    const text = await response.text();
    let payload = null;
    if (text !== '') {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      const code = payload?.error?.code ?? '';
      const message = payload?.error?.message ?? `知微请求失败（HTTP ${response.status}）`;
      throw new ZhiweiError(message, { status: response.status, code });
    }
    if (raw) {
      return { payload, text, status: response.status };
    }
    if (payload === null) {
      throw new ZhiweiError(`知微返回了无法解析的响应（HTTP ${response.status}）`);
    }
    return payload;
  }

  async listCategories() {
    return this.request('GET', '/api/v1/categories');
  }

  async listTopics() {
    return this.request('GET', '/api/v1/topics');
  }

  async uploadImage({ bytes, filename, mime }) {
    if (!this.token) {
      throw new Error('没有知微 API Token，无法上传图片');
    }
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mime }), filename);
    const { payload } = await this.request('POST', '/api/v1/uploads', {
      body: form,
      timeoutMs: 120_000,
      raw: true,
    });
    if (!payload?.url) {
      throw new Error('知微上传接口没有返回图片地址');
    }
    return payload.url;
  }

  async syncCourse(payload) {
    const response = await this.request('POST', '/api/v1/courses/sync', { body: payload });
    return response.result;
  }
}

const SECTION_TITLES = {
  books: '行远自迩',
  tracking: '彰往察来',
  papers: '沿波讨源',
  clinical: '辨影探微',
  notes: '杂谈',
};

/** Accept a section slug or its display title (for example books / 行远自迩). */
function resolveSectionSlug(input, categories) {
  const raw = String(input ?? '').trim();
  if (raw === '') {
    return null;
  }
  const lower = raw.toLowerCase();
  for (const [slug, title] of Object.entries(SECTION_TITLES)) {
    if (lower === slug || raw === title) {
      return slug;
    }
  }
  // Tolerate labels such as "行远自迩（books）".
  for (const [slug, title] of Object.entries(SECTION_TITLES)) {
    if (raw.includes(title) || new RegExp(`(^|[^a-z])${slug}([^a-z]|$)`, 'i').test(raw)) {
      return slug;
    }
  }
  const known = new Set(categories.map((category) => category.section));
  return known.has(raw) ? raw : null;
}

/**
 * Resolve the target course article location from the three choices the user
 * makes in zhiwei: section (板块), category (栏目) and topic (专题). Only the
 * books section supports course-type articles; a missing topic is created by
 * the sync service when a normal (non-dry-run) sync runs.
 */
export async function resolveZhiweiTarget(client, { section, category, topic } = {}) {
  const { items: categories } = await client.listCategories();
  const sectionSlug = resolveSectionSlug(section, categories);
  if (!sectionSlug) {
    const available = categories
      .map((item) => item.section)
      .filter((value, index, list) => list.indexOf(value) === index)
      .map((slug) => `${SECTION_TITLES[slug] ?? slug}（${slug}）`)
      .join('、');
    throw new Error(`无法识别知微板块「${String(section ?? '').trim()}」。可用板块：${available}`);
  }
  if (sectionSlug !== 'books') {
    throw new Error(
      `知微的课程类文章只能写在「${SECTION_TITLES.books}」（books）板块，不能写到「${SECTION_TITLES[sectionSlug] ?? sectionSlug}」`,
    );
  }

  const wantedCategory = String(category ?? '').trim();
  if (wantedCategory === '') {
    throw new Error('需要提供知微栏目');
  }
  const inSection = categories.filter((item) => item.section === sectionSlug);
  const lowerCategory = wantedCategory.toLowerCase();
  const matched =
    inSection.find((item) => item.slug === wantedCategory || item.name === wantedCategory)
    ?? inSection.find(
      (item) =>
        item.slug.toLowerCase() === lowerCategory
        || item.name.toLowerCase() === lowerCategory,
    );
  if (!matched) {
    const available = inSection.map((item) => `${item.name}（${item.slug}）`).join('、') || '无';
    throw new Error(
      `「${SECTION_TITLES[sectionSlug]}」板块下找不到栏目「${wantedCategory}」。可用栏目：${available}`,
    );
  }

  const courseName = String(topic ?? '').trim();
  if (courseName === '') {
    throw new Error('需要提供知微专题名');
  }
  return {
    category: matched,
    courseName,
    section: { slug: sectionSlug, name: SECTION_TITLES[sectionSlug] },
  };
}

function nodeCandidates(config) {
  const candidates = [];
  if (config.nodePath) {
    candidates.push(expandHome(config.nodePath));
  }
  const executable = String(process.env.DSH_NODE_EXECUTABLE ?? '').trim();
  if (executable && /(^|[/\\])node(\.exe)?$/i.test(executable)) {
    candidates.push(executable);
  }
  if (!process.versions.electron) {
    candidates.push(process.execPath);
  }
  candidates.push('/usr/bin/node', '/usr/local/bin/node', path.join(homedir(), '.local', 'bin', 'node'));
  return candidates;
}

async function resolveNodeBinary(config) {
  for (const candidate of nodeCandidates(config)) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  return 'node';
}

/**
 * Direct database write through PersonalWeb's own script, used only when the
 * running site has not yet loaded /api/v1/courses/sync. It shares the service
 * and validation the HTTP route uses, and applies the same audit entry.
 */
export async function syncCourseViaCli({ personalwebDir, payload, config = {}, timeoutMs = 600_000 }) {
  const script = path.join(personalwebDir, 'scripts', 'course-sync.ts');
  const tsxCli = path.join(personalwebDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (!existsSync(script)) {
    throw new Error(`找不到同步脚本：${script}`);
  }
  if (!existsSync(tsxCli)) {
    throw new Error(`找不到 tsx：${tsxCli}`);
  }
  const node = await resolveNodeBinary(config);
  return new Promise((resolve, reject) => {
    const child = spawn(node, [tsxCli, script], {
      cwd: personalwebDir,
      env: { ...process.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`本地同步脚本超时（${Math.round(timeoutMs / 1000)} 秒）`));
      }
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`启动本地同步脚本失败：${error.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        let detail = stderr.trim();
        try {
          const parsed = JSON.parse(detail.split(/\r?\n/).filter(Boolean).at(-1) ?? '');
          detail = parsed?.error?.message ?? detail;
        } catch {
          // keep raw stderr
        }
        reject(new Error(detail || `本地同步脚本退出码 ${code}`));
        return;
      }
      try {
        const line = stdout
          .split(/\r?\n/)
          .map((item) => item.trim())
          .filter(Boolean)
          .at(-1);
        resolve(JSON.parse(line ?? ''));
      } catch {
        reject(new Error('本地同步脚本没有返回可解析的 JSON'));
      }
    });
    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}

/** HTTP sync first; fall back to the local script when the route is not live yet. */
export async function syncCourseWithFallback({ client, payload, personalwebDir, config }) {
  if (client.token) {
    try {
      const result = await client.syncCourse(payload);
      return { result, transport: 'http' };
    } catch (error) {
      if (!(error instanceof ZhiweiError) || (error.status !== 404 && error.status !== 405)) {
        throw error;
      }
      if (!existsSync(path.join(personalwebDir, 'scripts', 'course-sync.ts'))) {
        throw new Error(
          `知微站点还没有 /api/v1/courses/sync 接口（HTTP ${error.status}），`
            + `且 ${personalwebDir} 里没有 scripts/course-sync.ts 可回退；请重新构建并重启知微站点`,
        );
      }
      // Fall through to the local script.
    }
  }
  const result = await syncCourseViaCli({ personalwebDir, payload, config });
  return { result, transport: 'cli' };
}
