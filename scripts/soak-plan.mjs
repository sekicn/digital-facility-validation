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
  return { events, offline, revokedAt }
}

export function validateSoakSchedule(events, { offline, revokedAt }) {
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
    if (lastHeartbeatAt !== undefined) {
      const gap = Math.max(0, current - lastHeartbeatAt)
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
    const previousAt = previous?.lastHeartbeatAt ?? previous?.updatedAt
    if (!previousAt) throw Error('连续活跃时间检查点无效')
    const gap = Math.max(0, now() - Date.parse(previousAt))
    if (mode === 'full' && gap > maximum) throw Error('连续活跃时间不可从长中断恢复 ' + gap + 'ms')
    if (gap > maximum) {
      interrupted = true
      gaps.push({ from: Date.parse(previousAt), to: now(), gapMs: gap })
    }
    recoveredFromCheckpoint = true
    lastHeartbeatAt = now()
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
