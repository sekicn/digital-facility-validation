export function positiveLimit(value, label, maximum = Infinity) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) throw Error(label + '必须为有限正数')
  const cap = Number(maximum)
  if (Number.isNaN(cap) || cap <= 0) throw Error(label + '上限必须为有限正数')
  return Math.min(numeric, cap)
}

export function buildSoakEvents({ mode, durationMs, sampleMs, pauseAtEnd = false }) {
  const full = mode === 'full'
  const duration = positiveLimit(durationMs, '长稳时长')
  const interval = positiveLimit(sampleMs, '采样间隔')
  const offline = full ? { start: 5400000, end: 5430000 } : { start: 35000, end: 45000 }
  const revokedAt = durationMs - 15000
  const events = [
    { at: 0, id: 'pair' },
    { at: 0, id: 'sample-0' },
    { at: full ? 3600000 : 20000, id: 'renew' },
    { at: offline.start, id: 'offline-start' },
    { at: offline.end, id: 'offline-end' },
    { at: full ? 7200000 : 55000, id: 'service-restart' },
  ]
  const available = at => at < offline.start || at >= offline.end
  for (let at = 30000; at < revokedAt; at += 30000) {
    if (available(at)) events.push({ at, id: 'reading-' + at })
  }
  for (let at = interval; at < revokedAt; at += interval) {
    if (available(at)) events.push({ at, id: 'sample-' + at })
  }
  if (!pauseAtEnd) {
    events.push({ at: revokedAt, id: 'revoke' }, { at: durationMs, id: 'expire' })
  }
  events.sort((a, b) => a.at - b.at)
  return { events, offline, revokedAt, mode, sampleMs: interval }
}

function expectedSampleTimes({ sampleMs, offline, revokedAt }) {
  if (sampleMs === undefined) return null
  const interval = positiveLimit(sampleMs, '采样间隔')
  const times = []
  for (let at = 0; at < revokedAt; at += interval) {
    if (at < offline.start || at >= offline.end) times.push(at)
  }
  return times
}

export function assertNoMissedSamples(samples, plan, complete = false) {
  if (plan.mode !== 'full') return true
  const expected = expectedSampleTimes(plan)
  if (!expected) return true
  if (samples.length > expected.length || (complete && samples.length !== expected.length)) {
    throw Error('缺少采样：正式采样历史不完整')
  }
  samples.forEach((sample, index) => {
    if (sample.scheduleAtMs !== expected[index]) throw Error('缺少采样或采样顺序错误：位置 ' + index)
  })
  return true
}

export function validateSoakSchedule(events, { offline, revokedAt, sampleMs }) {
  let previous = -1
  let lastSample = -1
  for (const event of events) {
    if (event.at < previous) throw Error('时间表必须按时间排序')
    previous = event.at
    const sampled = event.id.startsWith('sample-') || event.id.startsWith('reading-')
    if (sampled && event.at >= offline.start && event.at < offline.end) throw Error('离线期间不得采样或读值：' + event.id)
    if (sampled && event.at >= revokedAt) throw Error('撤销后不得采样或读值：' + event.id)
    if (event.at >= revokedAt && !['revoke', 'expire'].includes(event.id)) throw Error('撤销后不得继续长稳操作：' + event.id)
    if (event.id.startsWith('sample-')) lastSample = event.at
  }
  if (lastSample >= revokedAt) throw Error('最后有效样本必须在撤销前完成')
  const expected = expectedSampleTimes({ sampleMs, offline, revokedAt })
  if (expected) {
    const actual = events.filter(event => event.id.startsWith('sample-')).map(event => event.at)
    if (actual.length !== expected.length || actual.some((at, index) => at !== expected[index])) {
      throw Error('缺少采样或采样时间表不完整')
    }
  }
  return true
}

export function createContinuityTracker({ mode, maxGapMs = 15000, now = () => Date.now() }) {
  const maximum = positiveLimit(maxGapMs, '最大连续活跃间隔')
  let lastHeartbeatAt
  let activeMs = 0
  let lastGapMs = 0
  let interrupted = false
  let recoveredFromCheckpoint = false
  const gaps = []
  const heartbeats = []
  function snapshot() {
    return {
      activeMs, lastHeartbeatAt, lastGapMs, interrupted, gaps: [...gaps],
      heartbeats: [...heartbeats], recoveredFromCheckpoint,
    }
  }
  function heartbeat() {
    const current = now()
    if (!Number.isFinite(current)) throw Error('连续活跃时间无效')
    if (lastHeartbeatAt !== undefined) {
      const gap = current - lastHeartbeatAt
      if (gap < 0) throw Error('连续活跃时间回拨')
      lastGapMs = gap
      if (gap > maximum) {
        interrupted = true
        gaps.push({ from: lastHeartbeatAt, to: current, gapMs: gap })
        if (mode === 'full') throw Error('连续活跃时间中断 ' + gap + 'ms，不能累计空档')
      } else activeMs += gap
    }
    lastHeartbeatAt = current
    heartbeats.push(current)
    return snapshot()
  }
  function resume(previous) {
    const previousAt = previous?.continuity?.lastHeartbeatAt
    if (!Number.isFinite(previousAt)) throw Error('连续活跃时间检查点无效')
    if (mode === 'full') throw Error('正式长跑禁止跨进程恢复')
    const current = now()
    if (!Number.isFinite(current)) throw Error('连续活跃时间检查点无效')
    const gap = current - previousAt
    if (gap < 0) throw Error('连续活跃时间回拨')
    lastGapMs = gap
    if (gap > maximum) {
      interrupted = true
      gaps.push({ from: previousAt, to: current, gapMs: gap })
    }
    recoveredFromCheckpoint = true
    lastHeartbeatAt = current
    return { recoveredFromCheckpoint: true, recoveryGapMs: gap }
  }
  return { heartbeat, resume, snapshot }
}

export function evaluatePowerSafety({ pmsetOutput, memoryOutput, minFreePercent = 33 }) {
  const acConnected = /Now drawing from 'AC Power'/.test(pmsetOutput)
  const match = memoryOutput.match(/System-wide memory free percentage:\s*(\d+(?:\.\d+)?)%/)
  const memoryFreePercent = match ? Number(match[1]) : NaN
  const minimum = positiveLimit(minFreePercent, '最小可用内存百分比', 100)
  if (!acConnected) return { allowed: false, acConnected: false, memoryFreePercent, reason: '电源状态不可确认或未连接 AC' }
  if (!Number.isFinite(memoryFreePercent)) return { allowed: false, acConnected, memoryFreePercent, reason: '系统内存压力不可确认' }
  if (memoryFreePercent < minimum) return { allowed: false, acConnected, memoryFreePercent, reason: '系统可用内存不足 ' + memoryFreePercent + '%' }
  return { allowed: true, acConnected, memoryFreePercent, reason: '' }
}

export function assertLinuxHostConfig({ platform, profile, chromeBin }) {
  if (platform !== 'linux') return true
  if (profile !== 'isolated-linux') throw Error('Linux 长稳必须设置 SOAK_HOST_PROFILE=isolated-linux')
  if (typeof chromeBin !== 'string' || !chromeBin.startsWith('/')) throw Error('Linux CHROME_BIN 必须为实际绝对路径')
  return true
}

export function parseLinuxMeminfo(text) {
  if (typeof text !== 'string') throw Error('Linux 内存信息缺失或非法')
  function field(name) {
    const match = text.match(new RegExp('^' + name + ':\\s+(\\d+)\\s+kB\\s*$', 'm'))
    if (!match) throw Error('Linux 内存信息缺失或非法：' + name)
    const bytes = Number(match[1]) * 1024
    if (!Number.isSafeInteger(bytes)) throw Error('Linux 内存信息缺失或非法：' + name)
    return bytes
  }
  const totalBytes = field('MemTotal')
  const availableBytes = field('MemAvailable')
  if (totalBytes <= 0 || availableBytes < 0 || availableBytes > totalBytes) throw Error('Linux 内存信息缺失或非法')
  return { totalBytes, availableBytes }
}

function linuxCgroupConstraint(cgroup) {
  if (cgroup == null) return { limited: false, version: null }
  if (![1, 2].includes(cgroup.version)) throw Error('cgroup 内存约束非法：版本未知')
  const rawLimit = typeof cgroup.limit === 'string' ? cgroup.limit.trim() : cgroup.limit
  if (rawLimit === 'max' || (cgroup.version === 1 && Number(rawLimit) >= 2 ** 60)) {
    return { limited: false, version: cgroup.version }
  }
  const limitBytes = Number(rawLimit)
  const usageBytes = Number(cgroup.usage)
  if (!Number.isSafeInteger(limitBytes) || limitBytes <= 0 || !Number.isSafeInteger(usageBytes) || usageBytes < 0) {
    throw Error('cgroup 内存约束非法')
  }
  return {
    limited: true, version: cgroup.version, limitBytes, usageBytes,
    availableBytes: Math.max(0, limitBytes - usageBytes),
  }
}

export function evaluateLinuxMemorySafety({ meminfo, cgroup = null, minFreePercent = 33 } = {}) {
  const minimum = positiveLimit(minFreePercent, '最小可用内存百分比', 100)
  try {
    const host = parseLinuxMeminfo(meminfo)
    const constraint = linuxCgroupConstraint(cgroup)
    const hostPercent = host.availableBytes / host.totalBytes * 100
    const cgroupPercent = constraint.limited ? constraint.availableBytes / constraint.limitBytes * 100 : 100
    const memoryFreePercent = Math.min(hostPercent, cgroupPercent)
    const availableBytes = constraint.limited ? Math.min(host.availableBytes, constraint.availableBytes) : host.availableBytes
    const totalBytes = constraint.limited ? Math.min(host.totalBytes, constraint.limitBytes) : host.totalBytes
    const allowed = memoryFreePercent >= minimum
    return {
      allowed, memoryFreePercent, memAvailableBytes: availableBytes, memTotalBytes: totalBytes,
      hostMemAvailableBytes: host.availableBytes, hostMemTotalBytes: host.totalBytes,
      cgroup: constraint, reason: allowed ? '' : '系统可用内存不足 ' + memoryFreePercent + '%',
    }
  } catch (error) {
    return { allowed: false, memoryFreePercent: NaN, cgroup: { limited: false }, reason: error.message }
  }
}

export function evaluateLinuxPowerSafety(supplies) {
  const unknown = { allowed: false, acConnected: null, powerSource: 'unknown', reason: 'Linux 电源状态不可确认' }
  if (!Array.isArray(supplies)) return unknown
  if (!supplies.length) return { allowed: true, acConnected: null, powerSource: 'none', reason: '' }
  let external = false
  for (const supply of supplies) {
    if (!supply || typeof supply.type !== 'string' || !supply.type.trim()) return unknown
    if (supply.type.trim().toLowerCase() === 'battery') continue
    const online = Number(supply.online)
    if (online !== 0 && online !== 1) return unknown
    if (online === 1) external = true
  }
  if (!external) return { allowed: false, acConnected: false, powerSource: 'unknown', reason: '未确认外部供电或存在电池约束' }
  return { allowed: true, acConnected: true, powerSource: 'external', reason: '' }
}

export function duTargets(workdir, evidence) {
  if (typeof workdir !== 'string' || !workdir || typeof evidence !== 'string' || !evidence) throw Error('磁盘检查路径无效')
  return [workdir, evidence]
}
export function sumDiskUsage(output) {
  return output.trim().split('\n').filter(Boolean).reduce((sum, line) => {
    const match = line.trim().match(/^(\d+)\s+(.+)$/)
    if (!match) throw Error('磁盘用量输出无效')
    return sum + Number(match[1])
  }, 0) / 1024
}

export async function cleanupActions(actions) {
  const errors = []
  for (const action of actions) {
    try { await action() } catch (error) { errors.push(error) }
  }
  return errors
}
