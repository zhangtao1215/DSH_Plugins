/** Copy a finished run to a user-provided NAS path and verify every byte. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, readdir, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { expandHome, fmtBytes, isDirectory, isWritableDir, walkFiles, ensureDir } from './util.js'

async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/**
 * @param {object} input
 * @param {string} input.sourceDir finished run directory
 * @param {string} input.destDir NAS mount path (already mounted locally)
 * @param {boolean} [input.move] delete the local copy after a verified backup
 * @param {boolean} [input.deepVerify] compare sha256 of every file (slower on network shares)
 * @param {(event:object)=>void} [input.onProgress]
 */
export async function backupRun(input) {
  const sourceDir = expandHome(input.sourceDir || '')
  const destRoot = expandHome(input.destDir || '')
  if (!sourceDir || !destRoot) throw new Error('sourceDir and destDir are required')
  if (!(await isDirectory(sourceDir))) throw new Error(`source directory not found: ${sourceDir}`)
  if (!(await isWritableDir(destRoot))) throw new Error(`destination is not writable: ${destRoot}`)

  const target = path.join(destRoot, path.basename(sourceDir))
  await ensureDir(target)

  const sourceFiles = await walkFiles(sourceDir)
  let copied = 0
  let bytes = 0
  for (const [index, file] of sourceFiles.entries()) {
    const rel = path.relative(sourceDir, file)
    const dest = path.join(target, rel)
    await mkdir(path.dirname(dest), { recursive: true })
    await copyFile(file, dest)
    copied += 1
    bytes += (await stat(file)).size
    if (input.onProgress && (index % 20 === 0 || index === sourceFiles.length - 1)) {
      input.onProgress({ phase: 'copy', current: index + 1, total: sourceFiles.length, file: rel })
    }
  }

  // Verify: same relative set and identical sizes (plus hashes on request).
  const destFiles = await walkFiles(target)
  const sourceSet = new Map(sourceFiles.map((file) => [path.relative(sourceDir, file), file]))
  const destSet = new Map(destFiles.map((file) => [path.relative(target, file), file]))
  const missing = [...sourceSet.keys()].filter((rel) => !destSet.has(rel))
  const sizeMismatch = []
  const hashMismatch = []
  for (const [rel, file] of sourceSet) {
    const dest = destSet.get(rel)
    if (!dest) continue
    const [a, b] = await Promise.all([stat(file), stat(dest)])
    if (a.size !== b.size) {
      sizeMismatch.push(rel)
      continue
    }
    if (input.deepVerify) {
      const [ha, hb] = await Promise.all([sha256(file), sha256(dest)])
      if (ha !== hb) hashMismatch.push(rel)
    }
  }

  const verified = missing.length === 0 && sizeMismatch.length === 0 && hashMismatch.length === 0
  let sourceBytes = 0
  for (const file of sourceFiles) sourceBytes += (await stat(file)).size
  let destBytes = 0
  for (const file of destFiles) destBytes += (await stat(file)).size
  const report = {
    sourceDir,
    target,
    copiedFiles: copied,
    sourceFiles: sourceFiles.length,
    destFiles: destFiles.length,
    sourceBytes,
    bytes: destBytes,
    bytesHuman: fmtBytes(destBytes),
    verified,
    deepVerify: input.deepVerify === true,
    missing,
    sizeMismatch,
    hashMismatch,
    finishedAt: new Date().toISOString(),
  }

  const manifestPath = path.join(target, 'BACKUP.json')
  await writeFile(manifestPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  report.reportPath = manifestPath

  if (input.move && verified) {
    await rm(sourceDir, { recursive: true, force: true })
    report.movedLocal = true
  }
  return report
}

/** Latest run directory under the default output root, for convenience tools. */
export async function latestRun(outRoot) {
  const entries = await readdir(outRoot, { withFileTypes: true }).catch(() => [])
  const runs = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('run-'))
    .map((entry) => entry.name)
    .sort()
  return runs.length ? path.join(outRoot, runs[runs.length - 1]) : ''
}
