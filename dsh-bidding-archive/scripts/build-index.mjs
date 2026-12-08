/**
 * Generate the plugin index files from package.json + the current commit.
 *
 *   node scripts/build-index.mjs [--commit <sha>] [--timestamp <unix>]
 *
 * Emits:
 * - index.json   — DSH plugin market index format 1, for Plugins → Discover →
 *                  Index sources and the plugin_market agent tool. Git sources
 *                  are pinned to an exact commit, so installs are reproducible.
 * - plugins.json — the dshmarket catalog shape (Add catalog), for users who run
 *                  the visual market instead.
 *
 * A new release: bump package.json version, commit, push, then rerun this
 * script and commit the regenerated files. The pinned commit is the one that
 * contained the code, so it precedes the index commit itself.
 */
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const argOf = (flag) => {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const repoUrl = String(argOf('--repo-url') || pkg.repository?.url || '')
  .replace(/^git\+/, '')
  .replace(/\.git$/, '')
const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(repoUrl)
if (!match) throw new Error(`package.json repository must be https://github.com/<owner>/<repo>, got ${repoUrl}`)
const owner = match[1]
const repo = match[2]

const commit = argOf('--commit') || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const outDir = argOf('--out-dir') ? path.resolve(argOf('--out-dir')) : root
await mkdir(outDir, { recursive: true })
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`not a commit sha: ${commit}`)
const publishTimestamp = Number(argOf('--timestamp')) || Math.floor(Date.now() / 1000)
const repoDir = String(argOf('--repo-dir') || pkg.repository?.directory || '').replace(/^\/+|\/+$/g, '')
const packagePath = repoDir || undefined
const homepage = repoDir
  ? `https://github.com/${owner}/${repo}/tree/main/${repoDir}`
  : `https://github.com/${owner}/${repo}`

const localeZh = JSON.parse(await readFile(path.join(root, 'locale', 'zh.json'), 'utf8'))
const localeEn = JSON.parse(await readFile(path.join(root, 'locale', 'en.json'), 'utf8'))
const iconSvg = await readFile(path.join(root, 'icon.svg'))
const icon = `data:image/svg+xml;base64,${iconSvg.toString('base64')}`

const title = { zh: localeZh.meta.title, en: localeEn.meta.title }
const description = { zh: localeZh.meta.description, en: localeEn.meta.description }

const index = {
  format: 1,
  title: { zh: '招投标存档', en: 'Bidding archive' },
  description: {
    zh: '只采中标公告的采集、原文存档与 NAS 备份插件目录',
    en: 'Catalog for the award-only notice crawler with raw-page archival and NAS backup',
  },
  metadata: {
    categories: {
      bidding: { title: { zh: '招投标', en: 'Tender & bidding' } },
    },
  },
  plugins: [
    {
      name: pkg.name,
      title,
      description,
      icon,
      author: owner,
      homepage,
      repository: { url: `https://github.com/${owner}/${repo}`, ...(packagePath ? { directory: packagePath } : {}) },
      metadata: {
        category: 'bidding',
        keywords: ['中标', '成交', 'award', '招投标', 'procurement', 'archive', 'nas'],
        labels: [],
        sortKeys: {},
      },
      versions: [
        {
          version: pkg.version,
          publishTimestamp,
          source: {
            type: 'git',
            url: `https://github.com/${owner}/${repo}`,
            commit,
            ...(packagePath ? { path: packagePath } : {}),
          },
          engines: { dsh: '>=0.1.0-rc.6' },
        },
      ],
    },
  ],
}

const catalog = {
  name: '招投标存档',
  updated: new Date(publishTimestamp * 1000).toISOString().slice(0, 10),
  categories: { bidding: { zh: '招投标', en: 'Tender & bidding' } },
  plugins: [
    {
      name: pkg.name,
      title,
      url: `https://github.com/${owner}/${repo}`,
      category: 'bidding',
      description,
      install: `dsh plugin add github:${owner}/${repo}`,
      git: `git+https://github.com/${owner}/${repo}.git#${commit}`,
      version: pkg.version,
      icon,
      added: new Date(publishTimestamp * 1000).toISOString().slice(0, 10),
    },
  ],
}

await writeFile(path.join(outDir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
if (!packagePath) {
  await writeFile(path.join(outDir, 'plugins.json'), `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
}
console.log(`wrote index.json + plugins.json for ${pkg.name}@${pkg.version} @ ${commit}`)
if (outDir === root) {
  console.log(`index URL: https://raw.githubusercontent.com/${owner}/${repo}/main/index.json`)
} else {
  console.log(`wrote into ${outDir}`)
}
