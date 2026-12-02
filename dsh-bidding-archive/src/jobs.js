/** In-process job registry so long crawls can run in the background. */

let counter = 0
const jobs = new Map()

export function startJob({ kind, label, run }) {
  const id = `bid-${Date.now().toString(36)}-${(counter += 1)}`
  const controller = new AbortController()
  const job = {
    id,
    kind,
    label,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: '',
    message: 'starting',
    logs: [],
    result: undefined,
    error: '',
    controller,
  }
  jobs.set(id, job)
  Promise.resolve()
    .then(() => run({ signal: controller.signal, progress: (message) => pushLog(job, message) }))
    .then((result) => {
      job.status = 'done'
      job.result = result
      job.finishedAt = new Date().toISOString()
      pushLog(job, 'finished')
    })
    .catch((error) => {
      job.status = controller.signal.aborted ? 'cancelled' : 'error'
      job.error = String(error?.message || error)
      job.finishedAt = new Date().toISOString()
      pushLog(job, `failed: ${job.error}`)
    })
  return job
}

function pushLog(job, message) {
  job.message = message
  job.logs.push(`${new Date().toISOString().slice(11, 19)} ${message}`)
  if (job.logs.length > 200) job.logs.splice(0, job.logs.length - 200)
}

export function getJob(id) {
  return jobs.get(id)
}

export function listJobs() {
  return [...jobs.values()]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map((job) => ({
      id: job.id, kind: job.kind, label: job.label, status: job.status,
      startedAt: job.startedAt, finishedAt: job.finishedAt, message: job.message,
      error: job.error,
    }))
}

export function cancelJob(id) {
  const job = jobs.get(id)
  if (!job) return { ok: false, error: 'unknown job id' }
  if (job.status !== 'running') return { ok: false, error: `job is already ${job.status}` }
  job.controller.abort()
  job.status = 'cancelling'
  pushLog(job, 'cancellation requested')
  return { ok: true, id, status: job.status }
}

export function cancelAll() {
  for (const job of jobs.values()) if (job.status === 'running') job.controller.abort()
}

export function jobSummary(job) {
  return {
    id: job.id,
    kind: job.kind,
    label: job.label,
    status: job.status,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    message: job.message,
    error: job.error,
    logs: job.logs.slice(-20),
    result: job.result,
  }
}
