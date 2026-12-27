import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { browserTest } from './browser.mjs'
import sharp from 'sharp'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'

process.env.CHROME_BIN ||= '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const settle = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-dcim-'))
  const owner = randomUUID()
  const upstream = await startTest()
  const app = await createApp({
    OWNER_KEY: owner,
    STORAGE: dir,
    TEST_ENDPOINT: upstream.url + '/devices',
    POLL_MS: '2000',
  })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    await app.close()
    await new Promise((resolve) => upstream.server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })
  const newPage = await browserTest(t)
  async function login() {
    const page = await newPage()
    page.setDefaultTimeout(15000)
    await page.goto(base)
    await page.locator('[type=password]').fill(owner)
    await button(page, '进入工作区').click()
    await page.waitForSelector('main')
    return page
  }
  async function put(patch, id = 'A') {
    const response = await fetch(upstream.url + '/__test__/devices/' + id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    assert.equal(response.status, 200)
  }
  return { base, newPage, login, put, dropConnections: () => app.server.closeAllConnections() }
}

async function createTemplate(page, key, direct = false) {
  const pending = page.waitForResponse(
    (response) => response.url().endsWith('/api/manage/templates/' + key) && response.request().method() === 'POST',
  )
  const name = direct ? (key === 'room' ? '从机房模板开始' : '从泵站模板开始') : (key === 'room' ? '使用机房模板' : '使用泵站模板')
  await button(page, name).click()
  assert.equal((await pending).status(), 200)
  await page.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
  await settle(page)
}

async function assertMappingLive(page) {
  await page.locator('output, .notice[role="alert"]').first().waitFor()
  const output = page.locator('output')
  if (!await output.count()) throw Error(await page.locator('.notice[role="alert"]').innerText())
  assert.equal(await output.getAttribute('data-quality'), 'live', await output.innerText())
}

async function bind(page, externalId = 'A') {
  await button(page, '绑定设备').click()
  if (externalId !== 'A') {
    await page.getByLabel('外部设备 ID', { exact: true }).fill(externalId)
    await page.keyboard.press('Tab')
  }
  await button(page, '测试映射').click()
  await assertMappingLive(page)
}

async function configureMetric(page, metric) {
  const fill = async (label, value) => {
    await page.getByLabel(label, { exact: true }).fill(String(value))
    await page.keyboard.press('Tab')
  }
  await fill('读数字段路径', metric.path)
  await fill('字段标签', metric.label)
  await fill('单位', metric.unit)
  await fill('越限 ≥', metric.threshold)
  const details = page.locator('.right details').filter({ hasText: '详情布局与状态规则' })
  if (await details.getAttribute('open') === null) await details.locator('summary').click()
  await fill('数值小数位', metric.precision ?? 1)
  if (metric.supplement) {
    await button(page, '添加字段').click()
    const field = page.locator('.right fieldset').filter({ hasText: 'JSON Pointer' }).last()
    await field.getByLabel('显示名', { exact: true }).fill(metric.supplement.label)
    await field.getByLabel('JSON Pointer', { exact: true }).fill(metric.supplement.path)
    await field.getByLabel('单位', { exact: true }).fill(metric.supplement.unit)
  }
  await button(page, '测试映射').click()
  await assertMappingLive(page)
}

async function publish(page) {
  await button(page, '保存').click()
  await page.getByText(/已保存 · r/).waitFor()
  await button(page, '发布只读版').click()
  const link = await page.getByLabel('分享链接').inputValue()
  assert.ok(link.includes('#'))
  await page.locator('.share').getByRole('button', { name: '关闭', exact: true }).click()
  return link
}

async function checkFrame(page, width, height) {
  await page.setViewportSize({ width, height })
  await settle(page)
  assert.equal(await page.evaluate(() => document.body.scrollWidth), width)
  assert.equal(await page.evaluate(() => document.body.scrollHeight), height)
  const shell = await page.locator('.dcim-shell').boundingBox()
  assert.deepEqual(shell && { width: shell.width, height: shell.height }, { width, height })
}

async function checkPresentationLayout(page, width, height) {
  await checkFrame(page, width, height)
  const problems = await page.evaluate(() => {
    const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect()
    const intersects = (a, b) =>
      !!a && !!b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
    const main = rect('.dcim-main')
    const detail = rect('.dcim-detail')
    const events = rect('.dcim-events')
    const objects = rect('.dcim-objects')
    const kpis = [...document.querySelectorAll('.dcim-summary > div')].map((node) => node.getBoundingClientRect())
    const issues = []
    if (!main || !detail || !events || !objects) return ['缺少大屏关键区域']
    if (intersects(detail, events)) issues.push('详情与告警区域重叠')
    if (intersects(objects, events)) issues.push('对象列表与告警区域重叠')
    if (intersects(objects, detail)) issues.push('对象列表与详情重叠')
    if (kpis.some((box, index) => kpis.slice(index + 1).some((other) => intersects(box, other))))
      issues.push('KPI 区域重叠')
    for (const [name, box] of [['详情', detail], ['告警', events], ['对象列表', objects]]) {
      if (box.left < main.left || box.right > main.right || box.top < main.top || box.bottom > main.bottom)
        issues.push(name + '超出画布边界')
    }
    for (const selector of ['.dcim-summary', '.dcim-detail', '.dcim-events', '.dcim-objects']) {
      const element = document.querySelector(selector)
      if (element && element.scrollWidth > element.clientWidth + 1) issues.push(selector + '横向溢出')
    }
    return issues
  })
  assert.deepEqual(problems, [], `${width}x${height} 大屏布局`)
}

test('搜索框 Esc 清空搜索并保留热点放置模式', { timeout: 45000 }, async t => {
  const { login } = await fixture(t)
  const page = await login()
  await button(page, '使用机房空间样板').click()
  await page.getByLabel('搜索资产', { exact: true }).waitFor()
  const placing = page.getByTitle('添加热点', { exact: true })
  await placing.click()
  for (const name of ['搜索对象', '搜索资产']) {
    const input = page.getByLabel(name, { exact: true })
    await input.fill('机柜')
    await input.press('Escape')
    assert.equal(await input.inputValue(), '')
    assert.ok(await input.evaluate(element => element === document.activeElement))
    assert.equal(await placing.getAttribute('aria-pressed'), 'true')
  }
  await placing.press('Escape')
  assert.equal(await placing.getAttribute('aria-pressed'), 'false')
})

test('附加流量缺失计入告警，主指标仍显示真实状态，同一对象只计一次', { timeout: 90000 }, async t => {
  const { login, newPage, put } = await fixture(t)
  const editor = await login()
  await editor.setViewportSize({ width: 1440, height: 900 })
  await createTemplate(editor, 'pump', true)
  await button(editor, '配置首台设备').click()
  await bind(editor)
  await configureMetric(editor, {
    path: '/metrics/dischargePressure', label: '出口压力', unit: 'MPa', threshold: 0.8, precision: 2,
    supplement: { label: '瞬时流量', path: '/metrics/flowRate', unit: 'm³/h' },
  })
  const anchor = editor.locator('.mapping-identity')
  const output = editor.locator('.mapping-result')
  assert.match(await anchor.innerText(), /循环泵 A[\s\S]*设备 ID · A/)
  assert.match(await output.innerText(), /越限阈值 ≥ 0.8 MPa/)
  assert.equal(await output.getAttribute('data-status'), 'normal')
  assert.ok(await anchor.evaluate(element => {
    const inspector = element.closest('.right')
    const rect = element.getBoundingClientRect()
    return inspector.scrollTop > 0 && rect.top >= inspector.getBoundingClientRect().top
      && rect.bottom < document.querySelector('.mapping-result').getBoundingClientRect().top
  }))
  const issues = []
  const primaryPath = editor.getByLabel('读数字段路径', { exact: true })
  if (await primaryPath.getAttribute('placeholder') !== '/metrics/temperature') issues.push('读数路径缺少具体示例')
  const example = editor.locator('.mapping-example')
  if (!await example.count() || !await example.textContent().then(text => text?.includes('/metrics/temperature') && text.includes('"items"')))
    issues.push('缺少折叠的 JSON 路径示例')
  const sample = editor.locator('.mapping-sample')
  if (!await sample.count() || !await sample.innerText().then(text => text.includes('仅含已映射路径') && text.includes('/metrics/dischargePressure')))
    issues.push('真实样本缺少范围与脱敏说明')
  const runTest = async () => {
    const pending = editor.waitForResponse(response => response.url().endsWith('/manage/test') && response.request().method() === 'POST')
    await button(editor, '测试映射').click()
    const response = await pending
    await settle(editor)
    return response
  }
  await primaryPath.fill('/metrics/not-found')
  await settle(editor)
  if (await output.count()) issues.push('修改路径后仍展示旧映射结果')
  if (!await editor.getByText('配置已修改，请重新测试。', { exact: true }).count()) issues.push('缺少重新测试提示')
  await runTest()
  if (!(await output.innerText()).includes('/metrics/not-found')) issues.push('主字段缺失未指出路径')
  await editor.screenshot({ path: 'evidence/pe-binding-path-error.png' })
  await primaryPath.fill('/metrics/dischargePressure')
  await runTest()
  await editor.locator('.mapping-result[data-quality=live]').waitFor()
  const supplement = editor.locator('.right fieldset').filter({ hasText: 'JSON Pointer' }).last().getByLabel('JSON Pointer', { exact: true })
  await supplement.fill('/metrics/missing-flow')
  await runTest()
  const fieldError = editor.locator('.mapping-field[data-quality=no_data]')
  if (!await fieldError.count() || !(await fieldError.innerText()).includes('/metrics/missing-flow'))
    issues.push('补充字段缺失没有管理端逐项预览')
  await editor.screenshot({ path: 'evidence/pe-binding-field-error.png' })
  await supplement.fill('/metrics/flowRate')
  const restored = await runTest()
  await editor.locator('.mapping-result[data-quality=live]').waitFor()
  const restoredBody = JSON.stringify(await restored.json())
  const diagnostic = JSON.parse(JSON.parse(restoredBody).diagnostics.sample)
  assert.deepEqual(Object.keys(diagnostic).sort(), ['/id', '/metrics/dischargePressure', '/metrics/flowRate', '/time'])
  assert.doesNotMatch(restoredBody, /authorization|cookie|secret|token|https?:\/\//i)
  if (await editor.locator('.mapping-field[data-quality=live]').count() !== 1) issues.push('补充字段恢复后未显示实时值')
  await editor.screenshot({ path: 'evidence/pe-binding-success.png' })
  assert.deepEqual(issues, [])
  await button(editor, '循环泵 B').click()
  await button(editor, '数据绑定').click()
  await bind(editor, 'B')
  const rules = editor.locator('.right details').filter({ hasText: '详情布局与状态规则' })
  if (await rules.getAttribute('open') === null) await rules.locator('summary').click()
  await button(editor, '添加优先规则').click()
  await editor.locator('.right fieldset').filter({ hasText: '比较值' }).last().getByLabel('比较值', { exact: true }).fill('35')
  await button(editor, '测试映射').click()
  await assertMappingLive(editor)
  await configureMetric(editor, {
    path: '/metrics/temperature', label: '温度', unit: '°C', threshold: 35, precision: 1,
    supplement: { label: '瞬时流量', path: '/metrics/flowRate', unit: 'm³/h' },
  })
  const groupSelected = async (name, groupName) => {
    await editor.locator('.tree-row .node').filter({ hasText: name }).click()
    await button(editor, '新建分组').click()
    await editor.getByLabel('实例名称', { exact: true }).fill(groupName)
  }
  await groupSelected('循环泵 A', '东区泵组')
  await groupSelected('循环泵 B', '西区泵组')
  await editor.locator('.tree-row .node').filter({ hasText: '循环泵 A' }).click()
  await editor.keyboard.press('Control+d')
  await editor.getByLabel('实例名称', { exact: true }).fill('循环泵 B')
  await groupSelected('供水管', '装饰区')
  await editor.locator('.tree-row').filter({ hasText: '装饰区' }).getByTitle('隐藏', { exact: true }).click()
  const viewer = await newPage()
  viewer.setDefaultTimeout(15000)
  await viewer.goto(await publish(editor))
  const count = viewer.locator('[data-metric=attention] strong')
  const normal = viewer.locator('[data-metric=normal] strong')
  const live = viewer.locator('[data-metric=live] strong')
  const events = viewer.locator('.dcim-event-list button')
  await viewer.locator('.dcim-detail dl').filter({ hasText: '128' }).waitFor()
  assert.equal(await count.innerText(), '0')
  assert.equal(await normal.innerText(), '2')
  assert.equal(await live.innerText(), '2')
  const compare = viewer.locator('.dcim-compare')
  assert.equal(await compare.locator('summary').count(), 1)
  await compare.locator('summary').click()
  const metricChoice = viewer.getByRole('combobox', { name: '对比指标', exact: true })
  await metricChoice.click()
  assert.deepEqual(await viewer.getByRole('option').allInnerTexts(), ['瞬时流量 · m³/h'], '不同标签和单位不得混合比较')
  await metricChoice.press('Escape')
  assert.equal(await compare.locator('.comparison-row').count(), 2)
  assert.match(await compare.locator('.comparison-row').filter({ hasText: '循环泵 A' }).innerText(), /128\s*m³\/h/)
  assert.match(await compare.locator('.comparison-row').filter({ hasText: '循环泵 B' }).innerText(), /132\s*m³\/h/)
  await compare.locator('.comparison-row').filter({ hasText: '循环泵 B' }).click()
  assert.match(await viewer.locator('.dcim-detail h2').innerText(), /循环泵 B/)
  await viewer.screenshot({ path: 'evidence/pe-metric-comparison.png' })
  await compare.locator('summary').click()
  assert.equal(await compare.getAttribute('open'), null, '关闭对比后不得改变原展示')
  await button(viewer, '全部空间').click()
  const search = viewer.getByRole('searchbox', { name: '搜索可见对象' })
  assert.equal(await search.count(), 1)
  const choose = async (label, option) => {
    await viewer.getByRole('combobox', { name: label, exact: true }).click()
    await viewer.getByRole('option', { name: option, exact: true }).click()
  }
  await search.fill('循环泵 B')
  assert.equal(await viewer.locator('.dcim-object-list .node').count(), 1)
  await choose('显示范围', '全部对象')
  assert.equal(await viewer.locator('.dcim-object-list .node').count(), 2)
  assert.equal(await viewer.locator('.node-path').filter({ hasText: '东区泵组' }).count(), 1)
  assert.equal(await viewer.locator('.node-path').filter({ hasText: '西区泵组' }).count(), 1)
  await viewer.screenshot({ path: 'evidence/pe-viewer-search-groups.png' })
  await choose('空间分组', '东区泵组')
  assert.equal(await viewer.locator('.node-path').filter({ hasText: '西区泵组' }).count(), 0)
  await viewer.locator('.dcim-object-list .node').filter({ hasText: '循环泵 B' }).filter({ hasText: '未绑定' }).dblclick()
  await viewer.locator('.dcim-unmapped').waitFor()
  await choose('显示范围', '已绑定设备')
  assert.equal(await viewer.locator('.dcim-object-list .node').filter({ hasText: '未绑定' }).count(), 0, '切回已绑定设备后不得残留其他对象')
  await choose('显示范围', '全部对象')
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  assert.ok(await search.evaluate(element => element === document.activeElement))
  assert.equal(await viewer.getByRole('button', { name: '供水管', exact: true }).count(), 0, '隐藏祖先的对象不得通过搜索暴露')
  await choose('空间分组', '全部分组')
  await search.fill('不存在的设备')
  await viewer.getByText('没有符合当前条件的对象。', { exact: true }).waitFor()
  await button(viewer, '清除搜索与筛选').click()
  assert.equal(await search.inputValue(), '')
  assert.equal(await viewer.locator('.dcim-object-list .node').count(), 2)
  await viewer.locator('.dcim-object-list .node').filter({ hasText: '循环泵 A' }).click()
  await button(viewer, '全部空间').click()
  await put({ mode: 'missing-flow' })
  await events.filter({ hasText: '循环泵 A' }).filter({ hasText: /瞬时流量\s*—\s*无数据/ }).waitFor()
  assert.equal(await count.innerText(), '2')
  assert.equal(await normal.innerText(), '0')
  assert.equal(await live.innerText(), '2')
  assert.equal(await viewer.locator('.dcim-detail .status').innerText(), '正常')
  assert.equal(await viewer.locator('.dcim-detail .quality').getAttribute('data-quality'), 'live')
  if (await compare.getAttribute('open') === null) await compare.locator('summary').click()
  await compare.getByText('当前没有同标签、同单位的可比较数值指标。', { exact: true }).waitFor()
  await choose('显示范围', '仅异常')
  assert.equal(await viewer.locator('.dcim-object-list .node').count(), 2)
  await put({ mode: 'missing-flow', temperature: 39.5 }, 'B')
  await events.filter({ hasText: /循环泵 B[\s\S]*告警/ }).waitFor()
  assert.equal(await count.innerText(), '2')
  assert.equal(await normal.innerText(), '0')
  assert.equal(await live.innerText(), '2')
  assert.match(await events.first().innerText(), /循环泵 B/, '普通告警应排在其他设备的字段缺数据之前')
  await viewer.screenshot({ path: 'evidence/pe-alert-warning-priority.png' })
  await viewer.setViewportSize({ width: 390, height: 844 })
  assert.equal(await viewer.evaluate(() => document.body.scrollWidth), 390)
  assert.ok(await viewer.locator('.dcim-object-filters').evaluate(element => {
    const box = element.getBoundingClientRect()
    return box.left >= 0 && box.right <= innerWidth
  }))
  await viewer.screenshot({ path: 'evidence/pe-viewer-filter-mobile.png' })
  await viewer.setViewportSize({ width: 1366, height: 768 })
  await put({ mode: 'missing-flow', dischargePressure: 0.86 })
  await events.filter({ hasText: '出口压力 0.86 MPa ≥ 0.80 MPa' }).waitFor()
  assert.match(await events.first().innerText(), /循环泵 A/, '越限应排在普通告警之前')
  const criticalEvent = events.filter({ hasText: '循环泵 A' })
  assert.match(await criticalEvent.locator('.dcim-event-issue').first().innerText(), /出口压力 0.86 MPa ≥ 0.80 MPa/)
  assert.match(await criticalEvent.locator('.dcim-event-issue').nth(1).innerText(), /瞬时流量\s*—\s*无数据/)
  await viewer.locator('.model-tag[data-status=critical]').filter({ hasText: '0.86' }).waitFor()
  await viewer.locator('.model-tag[data-status=warning]').filter({ hasText: '39.5' }).waitFor()
  assert.equal(await events.count(), 2)
  assert.equal(await count.innerText(), '2')
  await viewer.screenshot({ path: 'evidence/pe-alert-critical.png' })
  await criticalEvent.click()
  await button(viewer, '全部空间').click()
  const received = await viewer.locator('.dcim-timestamp').innerText()
  await put({ mode: 'limited' })
  await viewer.locator('.dcim-detail .quality[data-quality=stale]').waitFor()
  assert.equal(await viewer.locator('.dcim-detail .reading').innerText(), '—')
  assert.equal(await viewer.locator('.dcim-detail .status').innerText(), '未知')
  assert.equal(await viewer.locator('.dcim-timestamp').innerText(), received)
  assert.equal(await live.innerText(), '0')
  assert.equal(await normal.innerText(), '0')
  assert.equal(await count.innerText(), '2')
  assert.equal(await events.count(), 2)
  await viewer.screenshot({ path: 'evidence/pe-alert-stale.png' })
  await put({ mode: 'ok', dischargePressure: 0.42, flowRate: 128 })
  await put({ temperature: 25.1 }, 'B')
  await viewer.locator('.dcim-event-list').waitFor({ state: 'detached' })
  assert.equal(await count.innerText(), '0')
  assert.equal(await normal.innerText(), '2')
  assert.equal(await live.innerText(), '2')
  assert.equal(await compare.locator('.comparison-row').count(), 2, '恢复后应重新出现两条实时比较值')
  await viewer.setViewportSize({ width: 390, height: 844 })
  await compare.scrollIntoViewIfNeeded()
  assert.ok(await compare.evaluate(element => {
    const box = element.getBoundingClientRect()
    return box.left >= 0 && box.right <= innerWidth
  }))
  await viewer.screenshot({ path: 'evidence/pe-metric-comparison-mobile.png' })
  await viewer.close()
})

test('PE 发布前区分完整配置、当前诊断与静态对象', { timeout: 90000 }, async t => {
  const { login, put } = await fixture(t)
  const page = await login()
  const issues = []
  await createTemplate(page, 'room', true)
  const dialog = page.locator('dialog[aria-labelledby="publish-title"]')
  await button(page, '发布设置').click()
  for (const [key, value] of [['configured', '0 个'], ['verified', '0 个'], ['static', '3 个']]) {
    const metric = dialog.locator(`[data-check=${key}]`)
    if (!await metric.count() || await metric.innerText() !== value) issues.push(`静态发布计数错误：${key}`)
  }
  if (!await dialog.getByText('未绑定对象按静态模型展示，不要求绑定。', { exact: true }).count()) issues.push('缺少静态发布说明')
  await page.screenshot({ path: 'evidence/pe-publish-static.png' })
  await button(dialog, '取消').click()
  assert.ok((await publish(page)).includes('#'), '纯静态场景应可发布')
  await button(page, '配置首台设备').click()
  await button(page, '绑定设备').click()
  const guideStep = page.locator('.guide-steps li').nth(1)
  if (await guideStep.getAttribute('data-state') === 'done') issues.push('未测试绑定被引导标为完成')
  const advancedPaths = page.locator('details').filter({ hasText: '高级路径与有效期' })
  if (await advancedPaths.getAttribute('open') === null) await advancedPaths.locator('summary').click()
  await page.getByLabel('有效期（秒）', { exact: true }).fill('4')
  await put({}, 'A')
  await button(page, '测试映射').click()
  await assertMappingLive(page)
  if (await guideStep.getAttribute('data-state') !== 'done') issues.push('真实测试成功后引导未完成')
  await button(page, '发布设置').click()
  for (const [key, value] of [['configured', '1 个'], ['verified', '1 个'], ['static', '2 个']]) {
    const metric = dialog.locator(`[data-check=${key}]`)
    if (!await metric.count() || await metric.innerText() !== value) issues.push(`有效发布计数错误：${key}`)
  }
  await page.screenshot({ path: 'evidence/pe-publish-valid.png' })
  await dialog.locator('[data-publish-issue=diagnostic]').waitFor()
  if (!await dialog.locator('[data-publish-issue=diagnostic]').count()) issues.push('停留页面后过期诊断未转为异常')
  if (await dialog.locator('[data-check=verified]').innerText() !== '0 个') issues.push('过期诊断仍计入当前有效')
  if (!await dialog.getByText('诊断仅为单次检查，不代表持续实时有效。', { exact: true }).count()) issues.push('未明确诊断不等于实时监控')
  await page.screenshot({ path: 'evidence/pe-publish-expired.png' })
  await button(dialog, '取消').click()
  await put({}, 'A')
  await button(page, '测试映射').click()
  await assertMappingLive(page)
  await button(page, '配置下一台设备').click()
  await button(page, '绑定设备').click()
  await page.getByLabel('外部设备 ID', { exact: true }).fill('')
  if (await guideStep.getAttribute('data-state') === 'done') issues.push('已验证加不完整绑定仍显示完成')
  await page.screenshot({ path: 'evidence/pe-publish-mixed.png' })
  await page.getByLabel('外部设备 ID', { exact: true }).fill('B')
  await page.locator('.tree-row .node').filter({ hasText: '机架 A' }).click()
  await button(page, '数据绑定').click()
  const path = page.getByLabel('读数字段路径', { exact: true })
  await path.fill('/metrics/not-found')
  await button(page, '测试映射').click()
  await page.locator('.mapping-result[data-quality=no_data]').waitFor()
  if (await guideStep.getAttribute('data-state') === 'done') issues.push('诊断失败仍被引导标为完成')
  await button(page, '发布只读版').click()
  await Promise.race([dialog.waitFor(), page.locator('.share').waitFor()])
  if (!await dialog.evaluate(element => element.open)) {
    issues.push('诊断失败没有发布前提示')
    await page.locator('.share').getByRole('button', { name: '关闭', exact: true }).click()
  } else {
    if (!await dialog.locator('[data-publish-issue=diagnostic]').count()) issues.push('缺少诊断失败发布提示')
    await page.screenshot({ path: 'evidence/pe-publish-diagnostic.png' })
    await button(dialog, '取消').click()
  }
  await path.fill('')
  await button(page, '发布只读版').click()
  await page.waitForFunction(() => document.querySelector('#publish-title')?.closest('dialog')?.open || document.querySelector('.notice[role=alert]'))
  if (!await dialog.evaluate(element => element.open)) issues.push('配置缺口没有发布前提示')
  else {
    if (!await dialog.locator('[data-publish-issue=configuration]').count()) issues.push('缺少配置缺口提示')
    if (!await button(dialog, '确认发布').isDisabled()) issues.push('配置不完整仍可确认发布')
    await button(dialog, '取消').click()
  }
  assert.deepEqual(issues, [])
})

test('首项目指引直接创建模板，并为内置测试来源提供可验证的映射默认值', { timeout: 90000 }, async (t) => {
  const { login } = await fixture(t)
  const page = await login()
  await page.getByRole('navigation', { name: '项目交付步骤' }).waitFor()
  assert.equal(await page.getByText('快速试用演示场景', { exact: true }).count(), 1)
  assert.equal(await page.getByText('从自己的模型开始', { exact: true }).count(), 1)
  assert.equal(await page.getByText(/连接本机测试来源后.*测试数据/).count(), 1)
  await page.screenshot({ path: 'evidence/dcim-onboarding.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  await settle(page)
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390)
  await button(page, '选择自己的 GLB / ZIP 模型').scrollIntoViewIfNeeded()
  await page.screenshot({ path: 'evidence/pe-onboarding-mobile.png' })
  const placeholderContrast = await page.getByLabel('搜索对象', { exact: true }).evaluate((input) => {
    const luminance = (color) => {
      const channels = color.match(/[\d.]+/g).slice(0, 3).map((value) => Number(value) / 255)
      const linear = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
    }
    const text = luminance(getComputedStyle(input, '::placeholder').color)
    const background = luminance(getComputedStyle(input.closest('.search')).backgroundColor)
    return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05)
  })
  assert.ok(placeholderContrast >= 4.5, `placeholder 对比度 ${placeholderContrast}`)
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    await page.setViewportSize({ width, height })
    await settle(page)
    await page.screenshot({ path: `evidence/space-editor-empty-${width}.png` })
  }
  await createTemplate(page, 'room', true)
  await button(page, '配置首台设备').click()
  await bind(page)
  assert.equal(await page.getByLabel('外部设备 ID', { exact: true }).inputValue(), 'A')
  assert.equal(await page.getByLabel('集合路径', { exact: true }).inputValue(), '/items')
  assert.equal(await page.getByLabel('设备 ID 路径', { exact: true }).inputValue(), '/id')
  assert.equal(await page.getByLabel('时间路径（可空）', { exact: true }).inputValue(), '/time')
  assert.equal(await page.getByLabel('读数字段路径', { exact: true }).inputValue(), '/metrics/temperature')
  assert.equal(await page.getByLabel('越限 ≥', { exact: true }).inputValue(), '35')
  await page.screenshot({ path: 'evidence/dcim-first-mapping.png' })
  await button(page, '发布设置').click()
  const publishConfig = page.getByRole('dialog', { name: '发布配置', exact: true })
  await publishConfig.waitFor()
  assert.equal(await publishConfig.getByLabel('分享有效期（天）', { exact: true }).inputValue(), '1')
  await publishConfig.getByText('仅当前只读版本', { exact: true }).waitFor()
  await page.screenshot({ path: 'evidence/dcim-publish-config.png' })
  await page.keyboard.press('Escape')
  await publishConfig.waitFor({ state: 'hidden' })
  await button(page, '收起指引').click()
  await button(page, '项目交付指引').waitFor()
  await button(page, '项目交付指引').click()
  await page.getByRole('navigation', { name: '项目交付步骤' }).waitFor()
  await button(page, '预览').click()
  await page.locator('.dcim-header .badge').filter({ hasText: '测试数据' }).waitFor()
  await button(page, '进入全屏').click()
  await page.locator('.dcim-shell[data-display-mode=immersive], .dcim-shell[data-display-mode=native]').waitFor()
  await page.keyboard.press('Escape')
  await button(page, '退出预览').waitFor()
  await page.locator('.dcim-shell[data-display-mode=window]').waitFor()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.waitForFunction(() => document.querySelector('[aria-label="减少动态"]')?.getAttribute('aria-pressed') === 'false')
  await button(page, '开始巡航').click()
  const previewSelection = await page.locator('.dcim-detail h2').innerText()
  await page.getByLabel('场景名', { exact: true }).focus()
  await page.keyboard.press('Escape')
  await button(page, '暂停巡航').waitFor()
  assert.equal(await page.locator('.dcim-detail h2').innerText(), previewSelection)
  await button(page, '进入全屏').focus()
  await page.keyboard.press('Escape')
  await button(page, '开始巡航').waitFor()
  await button(page, '退出预览').waitFor()
  assert.equal(await page.locator('.dcim-detail h2').innerText(), previewSelection)
  await button(page, '退出预览').click()
})

test('机房与泵站共享专业大屏，1080p 可读、键盘可选、全屏且异常不冒充正常', { timeout: 180000 }, async (t) => {
  const { newPage, login, put, dropConnections } = await fixture(t)
  const editor = await login()
  const releases = {}
  for (const [key, name] of [['room', '小型机房'], ['pump', '循环水泵站']]) {
    if (key === 'room') await createTemplate(editor, key, true)
    else {
      await editor.getByTitle('场景管理').click()
      await createTemplate(editor, key)
    }
    await pageName(editor, name)
    await button(editor, '配置首台设备').click()
    await bind(editor, 'A')
    await editor.locator('.tree-row .node').nth(1).click()
    await button(editor, '数据绑定').click()
    await bind(editor, 'B')
    await button(editor, '保存').click()
    await editor.getByText(/已保存 · r/).waitFor()
    await editor.setViewportSize({ width: 1920, height: 1080 })
    await settle(editor)
    await editor.screenshot({ path: `evidence/dcim-${key}-editor-1920.png` })
    releases[key] = await publish(editor)
  }

  for (const [key, secondValue] of [['room', '25.1'], ['pump', '25.1']]) {
    const viewer = await newPage()
    viewer.setDefaultTimeout(15000)
    await viewer.goto(releases[key])
    await viewer.locator('.dcim-shell').waitFor()
    await viewer.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
    await viewer.locator('.reading').filter({ hasText: '24.1' }).waitFor()
    await viewer.locator('.quality[data-quality=live]').waitFor()
    assert.equal(await viewer.locator('.dcim-shell input[type=password]').count(), 0)
    assert.equal(await viewer.locator('.dcim-shell').getAttribute('data-presentation'), 'true')
    assert.equal(await viewer.locator('[data-metric=live] strong').innerText(), '2')
    assert.equal(await viewer.locator('[data-metric=attention] strong').innerText(), '0')
    assert.equal(await viewer.locator('[data-metric=pending] strong').innerText(), '1')
    await viewer.locator('.model-tag').filter({hasText:'24.1'}).waitFor()
    for (const [width, height] of [[1920, 1080], [1440, 900], [1280, 720], [3840, 2160]]) {
      await checkFrame(viewer, width, height)
      await viewer.screenshot({path: `evidence/pe-${key}-${width}.png`})
    }
    await viewer.setViewportSize({width:1280,height:720})
    assert.equal(await viewer.locator('button[data-cruise]').isDisabled(), true)
    await viewer.emulateMedia({ reducedMotion: 'no-preference' })
    await button(viewer, '开始巡航').click()
    await button(viewer, '暂停巡航').click()
    await viewer.emulateMedia({ reducedMotion: 'reduce' })
    await viewer.waitForSelector('button[data-cruise]:disabled')
    await viewer.emulateMedia({ reducedMotion: 'no-preference' })
    for (const label of ['均衡', '精细', '流畅']) await button(viewer, '画质 · ' + label).click()
    await put({temperature:39.5})
    try {
      await viewer.locator('.model-tag[data-status=critical]').filter({hasText:'39.5'}).click()
    } catch (error) {
      console.log('无分组越限诊断', await viewer.locator('.dcim-detail').innerText(), await viewer.locator('.model-tag').allInnerTexts())
      await viewer.screenshot({ path: 'evidence/pe-no-group-critical-debug.png' })
      throw error
    }
    assert.match(await viewer.locator('.dcim-detail .reading').innerText(), /39.5/)
    await viewer.locator('.dcim-event-list button').filter({hasText:'越限'}).waitFor()
    await viewer.screenshot({path:`evidence/pe-${key}-alert.png`})
    await put({temperature:24.1})
    await viewer.locator('.reading').filter({hasText:'24.1'}).waitFor()
    await viewer.setViewportSize({ width: 1920, height: 1080 })
    const first = viewer.locator('.dcim-objects .node').first()
    await first.focus()
    await viewer.keyboard.press('ArrowDown')
    assert.match(await viewer.locator('.dcim-detail h2').innerText(), key === 'room' ? /机架 B/ : /循环泵 B/)
    await viewer.locator('.dcim-detail .reading').filter({hasText:String(secondValue)}).waitFor()
    assert.match(await viewer.locator('.reading').innerText(), new RegExp(secondValue))
    await viewer.keyboard.press('ArrowUp')
    await viewer.locator('.dcim-detail .reading').filter({hasText:'24.1'}).waitFor()
    assert.match(await viewer.locator('.reading').innerText(), /24.1/)
    await button(viewer, '进入全屏').focus()
    await viewer.keyboard.press('Enter')
    await viewer.waitForFunction(() => !!document.fullscreenElement || document.querySelector('.dcim-shell')?.getAttribute('data-display-mode') === 'immersive')
    const displayMode = await viewer.locator('.dcim-shell').getAttribute('data-display-mode')
    if (displayMode === 'immersive') await viewer.getByText('原生全屏未授权 · 当前为全视口沉浸模式', { exact: true }).waitFor()
    else assert.equal(displayMode, 'native')
    await button(viewer, '退出全屏').click()
    await viewer.waitForFunction(() => !document.fullscreenElement && document.querySelector('.dcim-shell')?.getAttribute('data-display-mode') === 'window')
    await settle(viewer)
    await viewer.screenshot({ path: `evidence/dcim-${key}-1920.png` })
    if (key === 'room') {
      await put({ mode: 'missing-field' })
      await viewer.locator('.quality[data-quality=no_data]').waitFor()
      assert.equal(await viewer.locator('.reading').innerText(), '—')
      assert.equal(await viewer.locator('.dcim-detail .status').innerText(), '未知')
      assert.equal(await viewer.locator('[data-metric=attention] strong').innerText(), '2')
      await viewer.screenshot({ path: 'evidence/dcim-no-data-1920.png' })
      await viewer.route('**/telemetry', (route) => route.abort())
      await viewer.reload()
      await viewer.locator('.dcim-shell').waitFor()
      await viewer.locator('.quality[data-quality=offline]').waitFor()
      assert.equal(await viewer.locator('.dcim-detail .status').innerText(), '未知')
      assert.match(await viewer.locator('.dcim-connection').innerText(), /重试/)
      await viewer.screenshot({ path: 'evidence/dcim-offline-1920.png' })
      await put({ mode: 'ok', temperature: 24.1 })
      await viewer.unroute('**/telemetry')
      await viewer.locator('.quality[data-quality=live]').waitFor()
      await viewer.locator('.reading').filter({ hasText: '24.1' }).waitFor()
      const received = await viewer.locator('.dcim-release-meta').innerText()
      assert.doesNotMatch(received, /最后接收 —/)
      assert.doesNotMatch(await viewer.locator('.dcim-clock').innerText(), /—/)
      dropConnections()
      await viewer.locator('.quality[data-quality=offline]').waitFor()
      assert.equal(await viewer.locator('.dcim-detail .reading').innerText(), '—')
      assert.equal(await viewer.locator('.dcim-detail .status').innerText(), '未知')
      assert.equal(await viewer.locator('.dcim-release-meta').innerText(), received)
      await viewer.screenshot({ path: 'evidence/dcim-offline-after-live-1920.png' })
      await viewer.locator('.quality[data-quality=live]').waitFor()
      await viewer.waitForFunction(
        (previous) => document.querySelector('.dcim-release-meta')?.textContent !== previous,
        received,
      )
    }
    await viewer.close()
  }
})

async function pageName(page, expected) {
  await page.waitForFunction((name) => document.querySelector('.title')?.value === name, expected)
}

test('PE 1280 编辑器计数、告警标题与选中浮签保持可读', { timeout: 90000 }, async t => {
  const { login, newPage, put } = await fixture(t)
  const editor = await login()
  await editor.setViewportSize({ width: 1280, height: 720 })
  await button(editor, '使用机房空间样板').click()
  await editor.locator('footer').filter({ hasText: '已载入 26 / 26' }).waitFor()
  const issues = await editor.evaluate(() => {
    const heading = document.querySelector('.tree-panel > h2')
    const count = heading?.querySelector('small')
    const problems = []
    if (!heading || !count) return ['缺少场景树计数']
    const lineHeight = Number.parseFloat(getComputedStyle(count).lineHeight)
    if (count.getBoundingClientRect().height > lineHeight + 1) problems.push('场景树计数换行')
    if (heading.scrollWidth > heading.clientWidth + 1) problems.push('场景树标题横向溢出')
    return problems
  })
  await editor.locator('.tree-row .node').first().click()
  await button(editor, '数据绑定').click()
  await bind(editor)
  const viewer = await newPage()
  await viewer.setViewportSize({ width: 1280, height: 720 })
  await viewer.goto(await publish(editor))
  await viewer.locator('footer').filter({ hasText: '已载入 26 / 26' }).waitFor()
  await put({ temperature: 39.5 })
  await viewer.locator('.dcim-detail .reading').filter({ hasText: '39.5' }).waitFor()
  await settle(viewer)
  issues.push(...await viewer.evaluate(() => {
    const problems = []
    const title = document.querySelector('.dcim-event-title span')
    const callout = document.querySelector('.model-tag[aria-pressed="true"]')
    if (!title || getComputedStyle(title).display === 'none') problems.push('告警标题不可见')
    if (!callout) problems.push('选中对象的越限浮签不可见')
    return problems
  }))
  await viewer.screenshot({ path: 'evidence/space-regression-1280.png' })
  assert.deepEqual(issues, [])
  await viewer.close()
})

test('PE 空间样板可修改、真实多指标绑定、巡航键盘和四尺寸发布回归', { timeout: 360000 }, async (t) => {
  const { login, newPage, put } = await fixture(t)
  const editor = await login()
  await editor.setViewportSize({width:1920,height:1080})
  for (const { key, title, label, nodes, bookmark, secondDevice } of [
    { key:'room', title:'数据机房 · 双排机列', label:'机房', nodes:26, bookmark:'机列与主走道', secondDevice:'机柜 B2-03' },
    { key:'pump', title:'循环水泵站 · 四泵双路', label:'泵站', nodes:9, bookmark:'泵组与双路管汇', secondDevice:'循环泵 04' },
  ]) {
    const boundCount = key === 'pump' ? 3 : 2
    const pressureMetric = {
      path:'/metrics/dischargePressure', label:'出口压力', unit:'MPa', threshold:.8, precision:2,
      supplement:{label:'瞬时流量',path:'/metrics/flowRate',unit:'m³/h'},
    }
    if (key === 'pump') await editor.getByTitle('场景管理').click()
    const created = editor.waitForResponse(r => r.url().endsWith('/api/manage/templates/' + key + '-space'))
    await button(editor, '使用' + label + '空间样板').click()
    const response = await created
    assert.equal(response.status(), 200, await response.text())
    const scene = await response.json()
    assert.equal(scene.nodes.length, nodes)
    assert.deepEqual(scene.bindings, [])
    assert.ok(scene.nodes.every(node => node.bindingId === null))
    assert.equal(scene.environment.grid, false)
    assert.equal(scene.cameraBookmarks.length, 2)
    await pageName(editor, title)
    const loaded = '已载入 ' + nodes + ' / ' + nodes
    await editor.locator('footer').filter({hasText:loaded}).waitFor()
    await editor.locator('.tree-row .node').nth(2).click()
    await button(editor, '属性').click()
    const x = scene.nodes[2].position[0] + .025
    await editor.getByLabel('位置 · mX', {exact:true}).fill(String(x))
    await editor.getByLabel('位置 · mX', {exact:true}).press('Tab')
    await editor.locator('.tree-row .node').first().click()
    await button(editor, '数据绑定').click()
    await button(editor, '绑定设备').click()
    const choice = editor.getByRole('combobox', {name:'数据源', exact:true})
    const selectedSource = await choice.inputValue()
    await choice.click()
    await choice.fill(selectedSource)
    await editor.getByRole('option', {name:selectedSource, exact:true}).waitFor()
    await choice.press('Escape')
    await editor.getByRole('listbox').waitFor({state:'hidden'})
    assert.equal(await choice.inputValue(), selectedSource)
    await button(editor, '测试映射').click()
    await assertMappingLive(editor)
    if (key === 'pump') await configureMetric(editor, pressureMetric)
    await button(editor, secondDevice).click()
    await button(editor, '数据绑定').click()
    await bind(editor, 'B')
    if (key === 'pump') {
      await configureMetric(editor, pressureMetric)
      await button(editor, '缓冲罐 01').click()
      await button(editor, '数据绑定').click()
      await bind(editor, 'C')
      await configureMetric(editor, {
        path:'/metrics/tankLevel', label:'缓冲罐液位', unit:'%', threshold:90, precision:0,
      })
    }
    for (const [width, height] of [[1280,720],[1440,900],[1920,1080]]) {
      await editor.setViewportSize({width,height})
      await settle(editor)
      await editor.screenshot({path:`evidence/space-${key}-editor-${width}.png`})
    }
    await editor.setViewportSize({width:390,height:844})
    await settle(editor)
    assert.equal(await editor.evaluate(() => document.body.scrollWidth), 390)
    await editor.locator('.narrow').waitFor()
    await editor.screenshot({path:`evidence/space-${key}-editor-mobile-390.png`,fullPage:true})
    await editor.setViewportSize({width:1920,height:1080})
    if (key === 'pump') {
      await editor.locator('.tree-row .node').filter({hasText:'循环泵 01'}).click()
      await button(editor, '数据绑定').click()
      await settle(editor)
      await editor.screenshot({path:'evidence/space-pump-pressure-editor-1920.png'})
    }
    await button(editor, '保存相机书签').click()
    const storyNaming = editor.getByRole('dialog', { name: '保存相机书签' })
    await storyNaming.getByLabel('书签名称').fill('汇报特写')
    await button(storyNaming, '确定').click()
    await editor.getByText('相机书签', { exact: true }).click()
    const moveUp = button(editor, '上移相机书签 汇报特写')
    assert.equal(await moveUp.count(), 1)
    await moveUp.click()
    await button(editor, '上移相机书签 汇报特写').click()
    await editor.screenshot({ path: `evidence/space-${key}-story-order.png` })
    const link = await publish(editor)
    const viewer = await newPage()
    await viewer.setViewportSize({width:1920,height:1080})
    const releaseId = new URL(link).searchParams.get('view')
    const [session] = await Promise.all([
      viewer.waitForResponse(r => r.url().endsWith('/releases/' + releaseId + '/session')),
      viewer.goto(link),
    ])
    assert.equal(session.status(), 200, await session.text())
    const manifest = await viewer.request.get(new URL('/api/releases/' + releaseId + '/manifest', link).href)
    assert.equal(manifest.status(), 200)
    const published = await manifest.json()
    assert.equal(published.nodes[2].position[0], x)
    assert.equal(Object.keys(published.cards).length, boundCount)
    assert.deepEqual(published.cameraBookmarks.map(bookmark => bookmark.name), ['汇报特写', bookmark, key === 'room' ? '分区俯视' : '检修路线俯视'])
    for (const original of scene.cameraBookmarks) {
      const preserved = published.cameraBookmarks.find(bookmark => bookmark.id === original.id)
      assert.deepEqual(preserved, original, '排序不得改变已保存相机快照')
    }
    const footer = viewer.locator('footer').filter({hasText:loaded})
    await footer.waitFor()
    for (const value of key === 'pump' ? ['0.42','0.45','62'] : ['24.1','25.1'])
      await viewer.locator('.model-tag[data-status=normal]').filter({hasText:value}).waitFor()
    assert.equal(await viewer.locator('[data-metric=live] strong').innerText(), String(boundCount))
    assert.equal(await viewer.locator('[data-metric=pending] strong').innerText(), String(nodes - boundCount))
    const overview = viewer.getByRole('button', { name: /对象总览/ })
    assert.equal(await overview.getAttribute('aria-expanded'), 'false')
    assert.equal(await viewer.locator('.dcim-object-list .node').count(), boundCount)
    await overview.click()
    assert.equal(await viewer.locator('.dcim-object-list .node').count(), nodes)
    await overview.click()
    const diagnostics = button(viewer, '渲染诊断')
    await checkFrame(viewer, 1920, 1080)
    await viewer.locator('.dcim-scene-label').waitFor()
    assert.doesNotMatch(await footer.innerText(), /Draw Call|LOD/)
    await diagnostics.click()
    await viewer.locator('.dcim-scene-label').waitFor({ state: 'detached' })
    const metrics = await footer.innerText()
    assert.ok(Number(metrics.match(/(\d+) 面/)?.[1]) < 60000, metrics)
    assert.ok(Number(metrics.match(/(\d+) Draw Call/)?.[1]) < 180, metrics)
    await diagnostics.click()
    console.log('PE 空间样板', title, '绑定', boundCount, metrics)
    for (const [width, height] of [[1280,720],[1440,900],[1920,1080],[3840,2160]]) {
      await checkPresentationLayout(viewer, width, height)
      await viewer.screenshot({path:`evidence/space-${key}-${width}.png`})
    }
    await viewer.setViewportSize({width:390,height:844})
    await settle(viewer)
    assert.equal(await viewer.evaluate(() => document.body.scrollWidth), 390)
    assert.ok(await viewer.locator('.dcim-shell').evaluate(element => element.scrollHeight > element.clientHeight))
    const mobileIssues = await viewer.evaluate(() => {
      const problems = []
      const title = document.querySelector('.dcim-title strong')
      if (title && title.scrollWidth > title.clientWidth + 1) problems.push('手机场景标题被截断')
      for (const label of document.querySelectorAll('.dcim-summary span')) {
        const style = getComputedStyle(label)
        if (label.getBoundingClientRect().height > Number.parseFloat(style.fontSize) * 2) problems.push('手机 KPI 标题换行：' + label.textContent)
      }
      const tools = document.querySelector('.dcim-main .tools')?.getBoundingClientRect()
      for (const tag of document.querySelectorAll('.model-tag')) {
        const box = tag.getBoundingClientRect()
        if (tools && box.left < tools.right && box.right > tools.left && box.top < tools.bottom && box.bottom > tools.top)
          problems.push('手机浮签被工具栏遮挡：' + tag.textContent)
      }
      return problems
    })
    const capture = await viewer.locator('.dcim-main > .viewport').screenshot()
    const { data, info } = await sharp(capture).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    let edge = 0, samples = 0
    for (let y = Math.floor(info.height * .35); y < info.height - 50; y++) {
      for (const x of [0, 1, info.width - 2, info.width - 1]) {
        const offset = (y * info.width + x) * info.channels
        if ([0, 1, 2].some(channel => Math.abs(data[offset + channel] - [5, 14, 23][channel]) > 35)) edge++
        samples++
      }
    }
    if (edge / samples > .02) mobileIssues.push(`手机模型触及画布左右边缘：${(edge / samples * 100).toFixed(1)}%`)
    await viewer.screenshot({path:`evidence/space-${key}-mobile-390.png`})
    assert.deepEqual(mobileIssues, [])
    await viewer.locator('.dcim-detail').scrollIntoViewIfNeeded()
    await viewer.screenshot({path:`evidence/space-${key}-mobile-detail-390.png`})
    await viewer.locator('.dcim-events').scrollIntoViewIfNeeded()
    await viewer.screenshot({path:`evidence/space-${key}-mobile-events-390.png`})
    await viewer.locator('.dcim-shell').evaluate(element => element.scrollTop = 0)
    await checkFrame(viewer, 1920, 1080)
    await viewer.getByText('相机书签', {exact:true}).click()
    await button(viewer, bookmark).click()
    await viewer.locator('.dcim-scene-label').waitFor({ state: 'detached' })
    await viewer.getByTitle('默认视角').click()
    await viewer.emulateMedia({reducedMotion:'no-preference'})
    await viewer.waitForFunction(() => document.querySelector('[aria-label="减少动态"]')?.getAttribute('aria-pressed') === 'false')
    const selectedBeforeEscape = await viewer.locator('.dcim-detail h2').innerText()
    await button(viewer, '开始巡航').click()
    await viewer.keyboard.press('Escape')
    await button(viewer, '开始巡航').waitFor()
    assert.equal(await viewer.locator('.dcim-detail h2').innerText(), selectedBeforeEscape)
    await button(viewer, '进入全屏').click()
    await viewer.locator('.dcim-shell[data-display-mode=immersive], .dcim-shell[data-display-mode=native]').waitFor()
    await button(viewer, '开始巡航').click()
    await viewer.keyboard.press('Escape')
    await viewer.locator('.dcim-shell[data-display-mode=window]').waitFor()
    await button(viewer, '开始巡航').waitFor()
    assert.equal(await viewer.locator('.dcim-detail h2').innerText(), selectedBeforeEscape)
    const captureCamera = async () => {
      await viewer.mouse.move(1, 1)
      await settle(viewer)
      const overlay = await viewer.addStyleTag({ content: '.tools,.model-tag,.dcim-story-controls,.dcim-scene-label{visibility:hidden!important}' })
      const image = await viewer.locator('.render canvas').screenshot()
      await overlay.evaluate(element => element.remove())
      return image
    }
    const beforeStory = await captureCamera()
    await button(viewer, '汇报演示').click()
    const story = viewer.locator('.dcim-story-controls')
    await story.waitFor()
    assert.equal(await story.locator('.story-title').innerText(), '汇报特写')
    assert.match(await story.locator('.story-progress').innerText(), /1 \/ 3/)
    await viewer.keyboard.press('ArrowRight')
    assert.equal(await story.locator('.story-title').innerText(), bookmark)
    await button(viewer, '下一站').click()
    assert.equal(await story.locator('.story-title').innerText(), key === 'room' ? '分区俯视' : '检修路线俯视')
    assert.equal(await button(viewer, '下一站').isDisabled(), true, '末站不得无限循环')
    assert.equal(await viewer.locator('[data-metric=live] strong').innerText(), String(boundCount))
    await viewer.screenshot({ path: `evidence/space-${key}-story-1920.png` })
    if (key === 'room') {
      await viewer.setViewportSize({ width: 390, height: 844 })
      assert.equal(await viewer.evaluate(() => document.body.scrollWidth), 390)
      assert.ok(await story.evaluate(element => {
        const box = element.getBoundingClientRect()
        return box.left >= 0 && box.right <= innerWidth
      }))
      await viewer.screenshot({ path: 'evidence/space-room-story-mobile.png' })
      await checkFrame(viewer, 1920, 1080)
    }
    await button(viewer, '结束演示').click()
    await story.waitFor({ state: 'detached' })
    const afterStory = await captureCamera()
    assert.ok(beforeStory.equals(afterStory), '结束演示必须恢复进入前视角')
    await button(viewer, '开始巡航').click()
    await button(viewer, '汇报演示').click()
    await story.waitFor()
    assert.equal(await button(viewer, '开始巡航').isVisible(), false, '演示与环绕巡航不得同时操作')
    await button(viewer, '结束演示').click()
    assert.equal(await button(viewer, '开始巡航').getAttribute('aria-pressed'), 'false')
    await button(viewer, '汇报演示').click()
    await viewer.keyboard.press('Escape')
    await story.waitFor({ state: 'detached' })
    if (key === 'pump') {
      await put({dischargePressure:.51})
      await viewer.locator('.model-tag[data-status=normal]').filter({hasText:'0.51'}).waitFor()
      assert.match(await viewer.locator('.dcim-detail .reading').innerText(), /0.51/)
      await put({flowRate:156})
      await viewer.locator('.dcim-detail dl').filter({hasText:'156'}).waitFor()
      assert.match(await viewer.locator('.dcim-detail dl').innerText(), /瞬时流量[\s\S]*m³\/h/)
      await viewer.locator('.dcim-objects .node').filter({hasText:'缓冲罐 01'}).click()
      await put({tankLevel:78}, 'C')
      await viewer.locator('.model-tag[data-status=normal]').filter({hasText:'78'}).waitFor()
      assert.match(await viewer.locator('.dcim-detail .reading').innerText(), /78/)
      assert.match(await viewer.locator('.dcim-detail .reading').innerText(), /%/)
      await viewer.locator('.dcim-objects .node').filter({hasText:'循环泵 01'}).click()
      await put({dischargePressure:.86})
      await viewer.locator('.model-tag[data-status=critical]').filter({hasText:'0.86'}).waitFor()
      assert.match(await viewer.locator('.dcim-detail .reading').innerText(), /0.86/)
    } else {
      await put({temperature:39.5})
      await viewer.locator('.model-tag[data-status=critical]').filter({hasText:'39.5'}).waitFor()
      assert.match(await viewer.locator('.dcim-detail .reading').innerText(), /39.5/)
    }
    for (const [width, height] of [[1280,720],[1920,1080]]) {
      await checkPresentationLayout(viewer, width, height)
      await viewer.screenshot({path:`evidence/space-${key}-alert-${width}.png`})
    }
    if (key === 'pump') {
      await put({mode:'missing-pressure'})
      await viewer.locator('.dcim-detail .quality[data-quality=no_data]').waitFor()
      assert.equal(await viewer.locator('.dcim-detail .reading').innerText(), '—')
      assert.equal(await viewer.locator('.dcim-detail .status').innerText(), '未知')
      await put({mode:'missing-flow'})
      await viewer.locator('.dcim-detail .reading').filter({hasText:'0.86'}).waitFor()
      assert.match(await viewer.locator('.dcim-detail dl').innerText(), /瞬时流量[\s\S]*—[\s\S]*无数据/)
      await viewer.locator('.dcim-objects .node').filter({hasText:'缓冲罐 01'}).click()
      await put({mode:'missing-level'})
      await viewer.locator('.dcim-detail .quality[data-quality=no_data]').waitFor()
      assert.equal(await viewer.locator('.dcim-detail .reading').innerText(), '—')
      assert.equal(await viewer.locator('.dcim-detail .status').innerText(), '未知')
      for (const [width, height] of [[1280,720],[1920,1080]]) {
        await checkPresentationLayout(viewer, width, height)
        await viewer.screenshot({path:`evidence/space-pump-no-data-${width}.png`})
      }
      await put({mode:'ok',dischargePressure:.42,flowRate:128})
      await put({tankLevel:62}, 'C')
      await viewer.locator('.normal .reading').filter({hasText:'62'}).waitFor()
      await viewer.locator('.dcim-objects .node').filter({hasText:'循环泵 01'}).click()
      await viewer.locator('.normal .reading').filter({hasText:'0.42'}).waitFor()
    } else {
      await put({mode:'missing-field'})
      await viewer.locator('.quality[data-quality=no_data]').waitFor()
      assert.equal(await viewer.locator('.dcim-detail .reading').innerText(), '—')
      await put({mode:'ok',temperature:24.1})
      await viewer.locator('.normal .reading').filter({hasText:'24.1'}).waitFor()
    }
    await viewer.close()
  }
})

test('PE 两个独立空场景上传、定位、绑定 REST、只读发布后经 SSE 越限', {timeout:120000}, async t => {
  const { newPage, login, put } = await fixture(t)
  const editor = await login()
  for (const [key, asset, x, temperature] of [['room','服务器机架',-0.6,38.2],['pump','循环泵',0.7,42.3]]) {
    await editor.getByTitle('场景管理').click()
    await button(editor, '新场景').click()
    const naming = editor.getByRole('dialog', {name:'新场景名称'})
    await naming.getByLabel('场景名称', {exact:true}).fill(asset+'监测')
    await button(naming, '确定').click()
    await pageName(editor, asset+'监测')
    if (key === 'room') {
      const start = button(editor, '选择自己的 GLB / ZIP 模型')
      assert.equal(await start.count(), 1)
      const chooser = editor.waitForEvent('filechooser')
      await start.press('Enter')
      await (await chooser).setFiles('packages/test-fixtures/'+asset+'.glb')
    } else {
      await editor.getByLabel('导入模型').setInputFiles('packages/test-fixtures/'+asset+'.glb')
      await editor.getByTitle('加入场景 · '+asset+'.glb').click()
    }
    await editor.locator('footer').filter({hasText:'已载入 1 / 1'}).waitFor()
    if (key === 'room') {
      await editor.getByLabel('实例名称', { exact: true }).fill('北侧机架')
      await editor.getByLabel('实例名称', { exact: true }).press('Tab')
      await editor.screenshot({ path: 'evidence/pe-own-model-editor.png' })
    }
    await button(editor,'属性').click()
    const position = editor.getByLabel('位置 · mX',{exact:true})
    await position.fill(String(x))
    await position.press('Tab')
    await button(editor,'数据绑定').click()
    await bind(editor)
    if (key === 'pump') {
      await button(editor, '保存相机书签').click()
      const naming = editor.getByRole('dialog', { name: '保存相机书签' })
      await naming.getByLabel('书签名称').fill('唯一视角')
      await button(naming, '确定').click()
    }
    const link = await publish(editor)
    const viewer = await newPage()
    const manifest = viewer.waitForResponse(r=>r.url().endsWith('/manifest'))
    const stream = viewer.waitForResponse(r=>r.url().endsWith('/telemetry'))
    await viewer.goto(link)
    assert.equal((await (await manifest).json()).nodes[0].position[0], x)
    assert.match((await stream).headers()['content-type'], /text\/event-stream/)
    await viewer.locator('.reading').filter({hasText:'24.1'}).waitFor()
    await viewer.locator('footer').filter({hasText:'已载入 1 / 1'}).waitFor()
    if (key === 'room') assert.match(await viewer.locator('.dcim-detail h2').innerText(), /北侧机架/)
    const storyEntry = button(viewer, '汇报演示')
    assert.equal(await storyEntry.count(), 1)
    assert.equal(await storyEntry.isDisabled(), true, '无书签或单书签场景必须明确降级')
    assert.equal(await storyEntry.getAttribute('title'), '至少保存两个相机书签后开始汇报')
    const singleCompare = viewer.locator('.dcim-compare')
    await singleCompare.locator('summary').click()
    await singleCompare.getByText('当前没有同标签、同单位的可比较数值指标。', { exact: true }).waitFor()
    await put({temperature})
    await viewer.locator('.critical .reading').filter({hasText:String(temperature)}).waitFor()
    await viewer.locator('.quality[data-quality=live]').waitFor()
    await viewer.screenshot({path:`evidence/upload-${key}.png`})
    await put({temperature:24.1})
    await viewer.locator('.normal .reading').filter({hasText:'24.1'}).waitFor()
    await viewer.close()
  }
})
