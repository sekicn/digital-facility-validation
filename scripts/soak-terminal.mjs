import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { loopFixture } from '../tests/terminal-loop-fixture.mjs'
import { newWork } from '../apps/studio/work-layout.ts'
import {
  buildSoakEvents, validateSoakSchedule, assertNoMissedSamples, positiveLimit, createContinuityTracker,
  assertLinuxHostConfig, evaluateLinuxMemorySafety, evaluateLinuxPowerSafety,
  evaluatePowerSafety, duTargets, sumDiskUsage, cleanupActions,
} from './soak-plan.mjs'

const exec = promisify(execFile)
const mode = process.env.SOAK_MODE === 'full' ? 'full' : 'pilot'
const full = mode === 'full'
if (full && process.env.SOAK_CONFIRM_24H !== '1') {
  console.error('正式 24 小时长跑不会自动开启：请确认隔离环境后设置 SOAK_CONFIRM_24H=1。')
  process.exit(2)
}
const hostProfile = process.env.SOAK_HOST_PROFILE || ''
assertLinuxHostConfig({ platform: process.platform, profile: hostProfile, chromeBin: process.env.CHROME_BIN || '' })
const durationMs = positiveLimit(process.env.SOAK_DURATION_MS || (full ? 86400000 : 150000), '长稳时长')
if (durationMs < 30000 || (!full && durationMs > 300000) || (full && durationMs !== 86400000)) {
  throw Error('pilot 时长范围为 30–300 秒；正式长跑固定为 86400 秒')
}
const sampleMs = full ? 900000 : 60000
const maxGapMs = positiveLimit(process.env.SOAK_MAX_GAP_MS || (full ? 15000 : 300000), '最大连续活跃间隔')
const continuity = createContinuityTracker({ mode, maxGapMs })
const limits = {
  rssMiB: positiveLimit(process.env.SOAK_MAX_RSS_MB || 2048, 'RSS 上限', 2048),
  cpuPercent: positiveLimit(process.env.SOAK_MAX_CPU_PERCENT || 150, 'CPU 上限', 150),
  frameP95Ms: positiveLimit(process.env.SOAK_MAX_FRAME_P95_MS || 250, '帧时 P95 上限', 250),
  evidenceMiB: positiveLimit(process.env.SOAK_MAX_EVIDENCE_MB || 64, '证据目录上限', 64),
  minFreeMiB: positiveLimit(process.env.SOAK_MIN_FREE_MB || 1024, '磁盘预留下限', 1024),
}
const resumeFile = process.env.SOAK_RESUME ? resolve(process.env.SOAK_RESUME) : ''
const previous = resumeFile ? JSON.parse(readFileSync(resumeFile, 'utf8')) : undefined
if (previous && previous.mode !== mode) throw Error('恢复文件的运行模式不一致')
if (previous && previous.durationMs > durationMs) throw Error('恢复文件的总时长超过本次 SOAK_DURATION_MS')
const runId = previous?.runId ?? randomUUID()
const ownerKey = 'soak-owner-' + runId
const editorKey = 'soak-editor-' + runId
const startedAt = previous?.startedAt ?? new Date().toISOString()
const startedMs = Date.parse(startedAt)
const workdir = previous?.workdir ?? mkdtempSync(join(tmpdir(), 'g3-soak-'))
const evidence = resolve(process.env.SOAK_EVIDENCE || 'evidence/g3-soak')
const statePath = resolve(process.env.SOAK_STATE || join(evidence, 'progress.json'))
const logPath = resolve(process.env.SOAK_LOG || join(evidence, 'soak-log.jsonl'))
const stopPath = resolve(process.env.SOAK_STOP_FILE || join(evidence, 'STOP'))
mkdirSync(dirname(statePath), { recursive: true })
mkdirSync(dirname(logPath), { recursive: true })
mkdirSync(workdir, { recursive: true })
const completedEvents = new Set(previous?.completedEvents ?? [])
const samples = previous?.samples ?? []
const pauseAtEnd = process.env.SOAK_PAUSE_AT_END === '1' && !previous
const soakPlan = buildSoakEvents({ mode, durationMs, sampleMs, pauseAtEnd })
let stopReason = ''
let base = ''
let fixture
let browser
let page
let registration
let connections = 0
let sessionResponses = 0
let lastTemperature = 24.1
const after = []
function elapsed() { return Math.max(0, Date.now() - startedMs) }
function timestamp() { return new Date().toISOString() }
function log(event, data = {}) {
  const entry = { at: timestamp(), elapsedMs: elapsed(), event, ...data }
  writeFileSync(logPath, JSON.stringify(entry) + '\n', { flag: 'a' })
  console.log(JSON.stringify(entry))
}
function checkpoint(status) {
  if (status === 'running' || status === 'completed') assertNoMissedSamples(samples, soakPlan, status === 'completed')
  const state = {
    schema: 'g3-soak-progress@1', runId, mode, status, startedAt, updatedAt: timestamp(),
    elapsedMs: elapsed(), durationMs, completedEvents: [...completedEvents], samples,
    workdir, g3Closed: false, limits, continuity: continuity.snapshot(),
  }
  mkdirSync(dirname(statePath), { recursive: true })
  const part = statePath + '.part'
  const fd = openSync(part, 'w')
  writeFileSync(fd, JSON.stringify(state, null, 2) + '\n')
  fsyncSync(fd)
  closeSync(fd)
  renameSync(part, statePath)
  log('checkpoint', { status })
}
function readLinuxPowerSupplies() {
  return readdirSync('/sys/class/power_supply').map(name => {
    const root = join('/sys/class/power_supply', name)
    const type = readFileSync(join(root, 'type'), 'utf8').trim()
    const onlinePath = join(root, 'online')
    const online = existsSync(onlinePath) ? Number(readFileSync(onlinePath, 'utf8').trim()) : undefined
    return { type, online }
  })
}
function readLinuxCgroup() {
  const records = readFileSync('/proc/self/cgroup', 'utf8').split('\n').filter(Boolean)
  for (const record of records) {
    const parts = record.split(':')
    const hierarchy = parts[0]
    const controllers = parts[1] ?? ''
    const path = parts.slice(2).join(':')
    if (hierarchy === '0' && controllers === '') {
      const root = join('/sys/fs/cgroup', path)
      const limit = readFileSync(join(root, 'memory.max'), 'utf8').trim()
      return { version: 2, limit, ...(limit === 'max' ? {} : { usage: readFileSync(join(root, 'memory.current'), 'utf8').trim() }) }
    }
    if (controllers.split(',').includes('memory')) {
      const root = join('/sys/fs/cgroup/memory', path)
      const limit = readFileSync(join(root, 'memory.limit_in_bytes'), 'utf8').trim()
      return { version: 1, limit, usage: readFileSync(join(root, 'memory.usage_in_bytes'), 'utf8').trim() }
    }
  }
  return null
}
async function platformSafety() {
  if (process.platform === 'linux') {
    const memory = evaluateLinuxMemorySafety({ meminfo: readFileSync('/proc/meminfo', 'utf8'), cgroup: readLinuxCgroup() })
    const power = evaluateLinuxPowerSafety(readLinuxPowerSupplies())
    return {
      ...memory, acConnected: power.acConnected, powerSource: power.powerSource,
      allowed: memory.allowed && power.allowed, reason: power.allowed ? memory.reason : power.reason,
    }
  }
  const [{ stdout: pmset }, { stdout: memoryPressure }] = await Promise.all([
    exec('pmset', ['-g', 'batt']),
    exec('memory_pressure', ['-Q']),
  ])
  return evaluatePowerSafety({ pmsetOutput: pmset, memoryOutput: memoryPressure })
}
async function processMetrics() {
  const [{ stdout: ps }, { stdout: du }, { stdout: df }, power] = await Promise.all([
    exec('ps', ['-eo', 'pid,ppid,rss,%cpu,command']),
    exec('du', ['-sk', ...duTargets(workdir, evidence)]),
    exec('df', ['-k', workdir]),
    platformSafety(),
  ])
  if (!power.allowed) throw Error('资源停止：' + power.reason)
  const rows = ps.trim().split('\n').slice(1).map(line => {
    const [pid, ppid, rss, cpu] = line.trim().split(/\s+/, 4)
    return { pid: Number(pid), ppid: Number(ppid), rss: Number(rss), cpu: Number(cpu) }
  })
  const owned = new Set([process.pid])
  let changed = true
  while (changed) {
    changed = false
    for (const row of rows) if (owned.has(row.ppid) && !owned.has(row.pid)) {
      owned.add(row.pid)
      changed = true
    }
  }
  const ownedRows = rows.filter(row => owned.has(row.pid))
  const rssMiB = ownedRows.reduce((sum, row) => sum + row.rss, 0) / 1024
  const cpuPercent = ownedRows.reduce((sum, row) => sum + row.cpu, 0)
  const evidenceMiB = sumDiskUsage(du)
  const freeLine = df.trim().split('\n').at(-1).trim().split(/\s+/)
  const freeMiB = Number(freeLine[3]) / 1024
  return {
    nodeRssMiB: Number((process.memoryUsage().rss / 1048576).toFixed(1)),
    rssMiB: Number(rssMiB.toFixed(1)), cpuPercent: Number(cpuPercent.toFixed(1)), evidenceMiB: Number(evidenceMiB.toFixed(2)), freeMiB: Number(freeMiB.toFixed(0)),
    power,
    sources: [
      'process.memoryUsage', 'ps -eo pid,ppid,rss,%cpu,command', 'du -sk', 'df -k',
      ...(process.platform === 'linux'
        ? ['/proc/meminfo', '/proc/self/cgroup', '/sys/fs/cgroup', '/sys/class/power_supply']
        : ['pmset -g batt', 'memory_pressure -Q']),
    ],
  }
}
async function checkResources() {
  const metrics = await processMetrics()
  if (metrics.rssMiB > limits.rssMiB) throw Error('资源停止：任务进程 RSS 超限 ' + metrics.rssMiB + ' MiB')
  if (metrics.cpuPercent > limits.cpuPercent) throw Error('资源停止：任务进程 CPU 超限 ' + metrics.cpuPercent + '%')
  if (metrics.evidenceMiB > limits.evidenceMiB) throw Error('资源停止：证据目录超限 ' + metrics.evidenceMiB + ' MiB')
  if (metrics.freeMiB < limits.minFreeMiB) throw Error('资源停止：可用磁盘不足 ' + metrics.freeMiB + ' MiB')
  return metrics
}
function stopFileExists() {
  if (stopReason) return true
  if (existsSync(stopPath)) {
    stopReason = '用户请求停止'
    return true
  }
  return false
}
async function wait(ms) {
  const end = Date.now() + ms
  let lastCheck = 0
  while (Date.now() < end) {
    if (stopFileExists()) throw Error('用户请求停止')
    const remaining = end - Date.now()
    await delay(Math.min(1000, remaining))
    continuity.heartbeat()
    if (Date.now() - lastCheck >= 5000) {
      await checkResources()
      lastCheck = Date.now()
    }
  }
  if (stopFileExists()) throw Error('用户请求停止')
}
async function shot(name) {
  await page.screenshot({ path: join(evidence, name + '.png') })
}
async function pairCurrent() {
  registration = registration ?? await fixture.issue(mode === 'full' ? Date.now() + 7200000 : Date.now() + 35000, fixture.release.id)
  await page.goto(base + '/?terminal=' + registration.id)
  await page.getByLabel('一次性配对码').fill(registration.code)
  await page.getByRole('button', { name: '配对并打开作品', exact: true }).click()
  await page.locator('.terminal-heading').filter({ hasText: '通道已连接' }).waitFor()
  assert.equal(fixture.streams.size, 1)
  await shot('01-connected')
  log('terminal.connected', { registration: 'paired', streams: fixture.streams.size })
}
async function assertConnected() {
  await page.locator('.terminal-heading').filter({ hasText: '通道已连接' }).waitFor()
  assert.equal(fixture.streams.size, 1)
  assert.doesNotMatch(await page.locator('body').innerText(), /无法打开|终端已撤销|终端授权已到期/)
}
async function readValue(value) {
  const response = await fetch(fixture.upstream.url + '/__test__/devices/A', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ temperature: value }),
  })
  assert.equal(response.status, 200)
  await page.locator('.terminal-devices article').first().locator('strong').filter({ hasText: String(value) }).waitFor({ timeout: 15000 })
  lastTemperature = value
  log('reading.changed', { value, streams: fixture.streams.size })
}
async function sample() {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '开启 3D', exact: true }).click()
  await page.locator('canvas').waitFor()
  const rendered = await page.evaluate(async () => {
    const frames = []
    let previous
    const started = performance.now()
    while (performance.now() - started < 2000) {
      const now = await new Promise(requestAnimationFrame)
      if (previous) frames.push(now - previous)
      previous = now
    }
    const footer = document.querySelector('.viewport footer')
    return {
      frames,
      geometries: Number(footer?.dataset.geometries || 0),
      textures: Number(footer?.dataset.textures || 0),
      lod: Number(footer?.dataset.lodMeshes || 0),
    }
  })
  await page.getByRole('button', { name: '收起 3D', exact: true }).click()
  await page.locator('canvas').waitFor({ state: 'detached' })
  assert.equal(await page.locator('canvas').count(), 0)
  const sorted = [...rendered.frames].sort((a, b) => a - b)
  const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : null
  if (p95 !== null && p95 > limits.frameP95Ms) throw Error('资源停止：帧时 P95 超限 ' + p95.toFixed(1) + ' ms')
  return {
    frameMs: rendered.frames.map(value => Number(value.toFixed(2))),
    frameP95Ms: p95 === null ? null : Number(p95.toFixed(2)),
    geometries: rendered.geometries, textures: rendered.textures, lodMeshes: rendered.lod,
    canvasAfterSample: 0, frameSource: 'requestAnimationFrame + renderer.info',
  }
}
async function phase(id, action) {
  if (id !== 'pair' && completedEvents.has(id)) {
    log('phase.skipped', { id })
    return
  }
  log('phase.start', { id })
  await action()
  continuity.heartbeat()
  completedEvents.add(id)
  checkpoint('running')
}
async function runSample(at) {
  const id = 'sample-' + at
  if (completedEvents.has(id)) return log('phase.skipped', { id })
  const rendered = await sample()
  const resources = await checkResources()
  samples.push({
    at: timestamp(), elapsedMs: elapsed(), scheduleAtMs: at,
    streams: fixture.streams.size, sessionResponses, connections,
    lastTemperature, ...rendered, resources,
  })
  completedEvents.add(id)
  checkpoint('running')
  log('sample', samples.at(-1))
}
async function renewAuthorization() {
  await fixture.login()
  const authorizedUntil = Date.now() + durationMs + 3600000
  await fixture.manage('PUT', 'terminals/' + registration.id + '/authorization', { authorizedUntil })
  await assertConnected()
  log('terminal.renewed', { authorizedUntil: new Date(authorizedUntil).toISOString(), streams: fixture.streams.size })
}
async function restartService() {
  base = await fixture.restart()
  await fixture.login()
  await page.goto(base + '/?terminal=' + registration.id)
  await assertConnected()
  await shot('03-service-restarted')
  log('service.restarted', { streams: fixture.streams.size })
}
async function revokeCurrent() {
  await fixture.login()
  await fixture.manage('DELETE', 'terminals/' + registration.id)
  await page.getByText('终端已撤销', { exact: true }).waitFor()
  assert.equal(fixture.streams.size, 0)
  await shot('04-revoked')
  log('terminal.revoked', { streams: fixture.streams.size })
}
async function expireAnother() {
  await fixture.login()
  registration = await fixture.issue(Date.now() + 10000, fixture.release.id)
  log('terminal.expiring', { authorizedUntil: new Date(registration.authorizedUntil).toISOString(), now: timestamp() })
  await pairCurrent()
  await delay(11000)
  log('terminal.expiryProbe', { body: await page.locator('body').innerText() })
  const session = await page.request.post(base + '/api/terminals/' + registration.id + '/session', { headers: { 'X-Studio': '1' } })
  log('terminal.session', await session.json())
  await page.getByText('终端授权已到期', { exact: true }).waitFor({ timeout: 20000 })
  assert.equal(fixture.streams.size, 0)
  await shot('05-expired')
  log('terminal.expired', { streams: fixture.streams.size })
}
async function assertDenied(expected) {
  const status = await page.evaluate(async id => {
    const response = await fetch('/api/terminals/' + id + '/session', { method: 'POST', headers: { 'X-Studio': '1' } })
    return response.status
  }, registration.id)
  assert.equal(status, expected)
  log('terminal.denied', { status })
}
async function buildEvents() {
  const plan = soakPlan
  validateSoakSchedule(plan.events, plan)
  const actions = {
    pair: pairCurrent, renew: renewAuthorization, 'service-restart': restartService,
    'offline-start': async () => {
      await page.context().setOffline(true)
      await page.getByText('连接中断，正在重连').waitFor()
      assert.equal(fixture.streams.size, 0)
      await shot('02-offline')
    },
    'offline-end': async () => {
      await page.context().setOffline(false)
      await assertConnected()
    },
    revoke: async () => { await revokeCurrent(); await assertDenied(403) },
    expire: async () => { await expireAnother(); await assertDenied(410) },
  }
  function runFor(at, id) {
    if (actions[id]) return actions[id]
    if (id.startsWith('sample-')) return () => runSample(at)
    return () => readValue([24.1, 27.6, 23.8][Math.floor(at / 30000) % 3])
  }
  return plan.events.map(event => ({ ...event, run: runFor(event.at, event.id) }))
}
async function cleanup() {
  const actions = []
  if (page?.context()) actions.push(() => page.context().close())
  if (browser) actions.push(() => browser.close())
  actions.push(...after)
  const errors = await cleanupActions(actions)
  if (errors.length) throw errors[0]
}
function trap() {
  stopReason = '用户请求停止'
}
process.once('SIGINT', trap)
process.once('SIGTERM', trap)
let result = 'failed'
try {
  log('run.start', { mode, runId, durationMs, sampleMs, resume: !!previous, limits, viewport: [390, 844], platform: process.platform, hostProfile })
  if (previous) log('continuity.resume', continuity.resume(previous))
  checkpoint('running')
  const fixtureT = { after: action => after.push(action) }
  fixture = await loopFixture(fixtureT, { ownerKey, editorKey, releaseDays: full ? 2 : 1, dir: workdir, keepDirectory: true })
  base = fixture.base
  const { manage, scene, publishLoop } = fixture
  const work = await manage('POST', 'works', { document: newWork(scene.sceneId) })
  const release = await publishLoop(work.id, 0)
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--enable-unsafe-swiftshader'],
  })
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(15000)
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  after.push(() => assert.deepEqual(pageErrors, []))
  page.on('request', request => {
    if (request.url().endsWith('/stream')) connections++
    if (request.url().endsWith('/session')) sessionResponses++
  })
  page.on('pageerror', error => { throw error })
  fixture.release = release
  checkpoint('running')
  for (const event of await buildEvents()) {
    const remaining = event.at - elapsed()
    if (remaining > 0) await wait(remaining)
    await phase(event.id, event.run)
  }
  result = previous ? 'completed' : pauseAtEnd ? 'paused' : 'completed'
  checkpoint(result)
  log('run.complete', { result, actualElapsedMs: elapsed(), g3Closed: false })
} catch (error) {
  result = stopReason ? 'stopped' : 'failed'
  log('run.failed', { result, message: error.message })
  checkpoint(result)
  console.error(error)
} finally {
  try { await cleanup() } catch (error) {
    result = 'failed'
    log('cleanup.failed', { message: error.message })
    checkpoint(result)
    console.error(error)
    process.exitCode = 1
  }
  if (result === 'failed' || result === 'stopped') process.exitCode = 1
  log('cleanup.complete', { result })
}
