import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { browserTest } from './browser.mjs'
import { createApp } from '../apps/server/index.mjs'
import { startClinicFixture } from '../apps/test-api/clinic-fixture.mjs'

process.env.CHROME_BIN ||= '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const settle = (page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
const sceneName = '医院门诊一层 · 环境与暖通（合成测试）'
const evidence = (name) => 'evidence/pe-clinic-' + name + '.png'

async function selectTree(page, name) {
  await page.locator('.tree-row .node').filter({ hasText: name }).first().click()
}
async function fill(page, label, value) {
  const input = page.getByLabel(label, { exact: true })
  await input.fill(String(value))
  await input.press('Tab')
}
async function place(page, asset, instances) {
  const tile = page.getByTitle('加入场景 · ' + asset + '.glb', { exact: true })
  for (const instance of instances) {
    await tile.click()
    await fill(page, '实例名称', instance.name)
    for (const [axis, value] of instance.position.entries())
      await fill(page, '位置 · m' + 'XYZ'[axis], value)
    if (instance.yaw) await fill(page, '旋转 · °Y', instance.yaw)
  }
}
async function upload(page, asset, first = false) {
  const path = 'packages/test-fixtures/' + asset + '.glb'
  const pending = page.waitForResponse(
    (response) =>
      response.url().includes('/api/manage/assets?name=') && response.request().method() === 'POST',
  )
  if (first) {
    const chooser = page.waitForEvent('filechooser')
    await button(page, '选择自己的 GLB / ZIP 模型').click()
    await (await chooser).setFiles(path)
  } else await page.getByLabel('导入模型', { exact: true }).setInputFiles(path)
  const response = await pending
  if (response.status() !== 200) {
    const visibleError = await page.locator('.notice[role=alert]').allInnerTexts()
    assert.fail(
      '上传 ' + asset + ' 返回 HTTP ' + response.status() + '；页面错误：' + visibleError.join(' | '),
    )
  }
  await page.getByTitle('加入场景 · ' + asset + '.glb', { exact: true }).waitFor()
}
async function choose(page, label, option) {
  await page.getByRole('combobox', { name: label, exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}
async function makeGroup(page, first, name, members) {
  await selectTree(page, first)
  await page.getByTitle('新建分组', { exact: true }).click()
  await fill(page, '实例名称', name)
  for (const member of members) {
    await selectTree(page, member)
    await choose(page, '所属分组', name)
  }
}
async function bind(page, node, config) {
  await selectTree(page, node)
  await button(page, '数据绑定').click()
  await button(page, '绑定设备').click()
  await fill(page, '外部设备 ID', config.id)
  await fill(page, '读数字段路径', config.path)
  await fill(page, '字段标签', config.label)
  await fill(page, '单位', config.unit)
  await fill(page, '越限 ≥', config.threshold)
  const details = page.locator('.right details').filter({ hasText: '详情布局与状态规则' })
  if ((await details.getAttribute('open')) === null) await details.locator('summary').click()
  await fill(page, '说明', '合成测试读数 · 仅验证通用配置流程')
  await fill(page, '数值小数位', config.precision)
  await button(page, '添加字段').click()
  const field = page.locator('.right fieldset').filter({ hasText: 'JSON Pointer' }).last()
  await field.getByLabel('显示名', { exact: true }).fill(config.supplement.label)
  await field.getByLabel('JSON Pointer', { exact: true }).fill(config.supplement.path)
  await field.getByLabel('单位', { exact: true }).fill(config.supplement.unit)
  const pending = page.waitForResponse(
    (response) => response.url().endsWith('/manage/test') && response.request().method() === 'POST',
  )
  await button(page, '测试映射').click()
  const response = await pending
  if (response.status() !== 200) assert.fail(await response.text())
  const output = page.locator('.mapping-result[data-quality=live]')
  await output.waitFor()
  assert.equal(await output.getAttribute('data-status'), 'normal', await output.innerText())
  assert.match(await output.innerText(), new RegExp('越限阈值 ≥ ' + config.threshold))
  const body = JSON.stringify(await response.json())
  assert.doesNotMatch(body, /privateNote|must-not-be-published|NOT CLINICAL/)
  assert.match(await page.locator('.mapping-identity').innerText(), new RegExp(config.id))
}
async function saveBookmark(page, name) {
  await button(page, '保存相机书签').click()
  const dialog = page.getByRole('dialog', { name: '保存相机书签', exact: true })
  await dialog.getByLabel('书签名称', { exact: true }).fill(name)
  await button(dialog, '确定').click()
}
async function assertLiveValue(page, value) {
  await page
    .locator('.dcim-detail .reading')
    .filter({ hasText: String(value) })
    .waitFor()
  await page.locator('.dcim-detail .quality[data-quality=live]').waitFor()
}
async function canvasImage(page) {
  await page.mouse.move(1, 1)
  await settle(page)
  return page.locator('.render canvas').screenshot()
}
async function overview(page) {
  await page.getByTitle('全景', { exact: true }).click()
  const canvas = await page.locator('.render canvas').boundingBox()
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2)
  await page.mouse.wheel(0, -450)
  await settle(page)
}

test(
  'PE15 通用医疗楼层从空场景经真实 Chrome UI 搭建、绑定、预览、发布与异常恢复',
  { timeout: 300000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-clinic-'))
    const owner = randomUUID()
    const upstream = await startClinicFixture()
    let app
    t.after(async () => {
      if (app) await app.close()
      upstream.server.closeAllConnections()
      await new Promise((resolve) => upstream.server.close(resolve))
      rmSync(dir, { recursive: true, force: true })
    })
    app = await createApp({
      OWNER_KEY: owner,
      STORAGE: dir,
      TEST_ENDPOINT: upstream.url + '/devices',
      POLL_MS: '2000',
    })
    const base = await app.listen({ host: '127.0.0.1', port: 0 })
    const newPage = await browserTest(t)
    const editor = await newPage()
    editor.setDefaultTimeout(20000)
    await editor.setViewportSize({ width: 1920, height: 1080 })
    await editor.goto(base)
    await editor.locator('[type=password]').fill(owner)
    await button(editor, '进入工作区').click()
    await editor.locator('main').waitFor()
    await editor.getByTitle('场景管理', { exact: true }).click()
    await button(editor, '新场景').click()
    const naming = editor.getByRole('dialog', { name: '新场景名称', exact: true })
    await naming.getByLabel('场景名称', { exact: true }).fill(sceneName)
    await button(naming, '确定').click()
    await editor.waitForFunction((name) => document.querySelector('.title')?.value === name, sceneName)
    assert.equal(await editor.locator('.title').inputValue(), sceneName)
    assert.match(await editor.locator('.tree-panel').innerText(), /当前|场景树 0|从模型库选择/)

    await upload(editor, '门诊楼层建筑', true)
    await fill(editor, '实例名称', '门诊建筑与公共空间')
    await upload(editor, '组合式空调机组')
    await place(editor, '组合式空调机组', [
      { name: '空调机组 AHU-01', position: [8, 0.25, -3.9] },
      { name: '空调机组 AHU-02', position: [8, 0.25, 0.8] },
    ])
    await upload(editor, '候诊联排座椅')
    await place(editor, '候诊联排座椅', [
      { name: '候诊座椅 A 区前排', position: [-7, 0.05, 0.8] },
      { name: '候诊座椅 B 区前排', position: [-3, 0.05, 0.8] },
      { name: '候诊座椅 A 区后排', position: [-7, 0.05, 4.1] },
      { name: '候诊座椅 B 区后排', position: [-3, 0.05, 4.1] },
    ])
    await upload(editor, '护士站台')
    await place(editor, '护士站台', [{ name: '门诊护士站', position: [-5.8, 0.05, -4.7] }])
    await upload(editor, '环境采集器')
    await place(editor, '环境采集器', [
      { name: '候诊区环境采集器 IAQ-01', position: [-10.2, 0.05, -2.5] },
      { name: '公共走廊环境采集器 IAQ-02', position: [2.8, 0.05, 4.6] },
    ])
    await makeGroup(editor, '空调机组 AHU-01', '暖通平台', ['空调机组 AHU-02'])
    await makeGroup(editor, '门诊护士站', '公共候诊区', [
      '候诊座椅 A 区前排',
      '候诊座椅 B 区前排',
      '候诊座椅 A 区后排',
      '候诊座椅 B 区后排',
      '候诊区环境采集器 IAQ-01',
      '公共走廊环境采集器 IAQ-02',
    ])
    await editor.getByTitle('场景环境', { exact: true }).click()
    await button(editor, '编辑环境').click()
    await editor.getByLabel('显示网格与展示底景', { exact: true }).uncheck()
    await editor.getByLabel('背景色', { exact: true }).evaluate((input) => {
      input.value = '#07141f'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await selectTree(editor, '门诊建筑与公共空间')

    const configurations = [
      [
        '空调机组 AHU-01',
        {
          id: 'TEST-AHU-01',
          path: '/metrics/supplyAirTemperature',
          label: '送风温度',
          unit: '°C',
          threshold: 24,
          precision: 1,
          supplement: { label: '风机电流', path: '/metrics/fanCurrent', unit: 'A' },
        },
      ],
      [
        '空调机组 AHU-02',
        {
          id: 'TEST-AHU-02',
          path: '/metrics/fanCurrent',
          label: '风机电流',
          unit: 'A',
          threshold: 10,
          precision: 1,
          supplement: { label: '送风温度', path: '/metrics/supplyAirTemperature', unit: '°C' },
        },
      ],
      [
        '候诊区环境采集器 IAQ-01',
        {
          id: 'TEST-IAQ-01',
          path: '/metrics/carbonDioxide',
          label: '二氧化碳',
          unit: 'ppm',
          threshold: 1000,
          precision: 0,
          supplement: { label: '相对湿度', path: '/metrics/relativeHumidity', unit: '%' },
        },
      ],
      [
        '公共走廊环境采集器 IAQ-02',
        {
          id: 'TEST-IAQ-02',
          path: '/metrics/relativeHumidity',
          label: '相对湿度',
          unit: '%',
          threshold: 70,
          precision: 1,
          supplement: { label: '二氧化碳', path: '/metrics/carbonDioxide', unit: 'ppm' },
        },
      ],
    ]
    for (const [node, config] of configurations) await bind(editor, node, config)
    assert.match(
      await editor.locator('.mapping-hint').filter({ hasText: '本机测试来源' }).innerText(),
      /当前接口响应/,
    )
    await selectTree(editor, '门诊建筑与公共空间')
    await overview(editor)
    await button(editor, '记住视角').click()
    await saveBookmark(editor, '门诊全景')
    await selectTree(editor, '暖通平台')
    await button(editor, '聚焦').click()
    await saveBookmark(editor, '暖通平台')
    await selectTree(editor, '公共候诊区')
    await button(editor, '聚焦').click()
    await saveBookmark(editor, '候诊公共区域')
    await editor.getByText('相机书签', { exact: true }).click()
    await button(editor, '门诊全景').click()
    await editor.getByText('相机书签', { exact: true }).click()
    await button(editor, '记住视角').click()
    await selectTree(editor, '空调机组 AHU-01')
    await button(editor, '选择').click()
    await overview(editor)
    await button(editor, '记住视角').click()
    await button(editor, '数据绑定').click()
    await button(editor, '测试映射').click()
    await editor.locator('.mapping-result[data-quality=live]').waitFor()
    await settle(editor)
    await editor.screenshot({ path: evidence('editor-1920') })
    await button(editor, '保存').click()
    await editor.getByText(/已保存 · r/).waitFor()

    await button(editor, '预览').click()
    await editor.locator('.dcim-title').filter({ hasText: '草稿预览' }).waitFor()
    await editor.locator('.dcim-header .badge').filter({ hasText: '测试数据' }).waitFor()
    await editor.locator('footer').filter({ hasText: '已载入 12 / 12' }).waitFor()
    await assertLiveValue(editor, '18.4')
    await editor.screenshot({ path: evidence('preview-1920') })
    await button(editor, '退出预览').click()
    await button(editor, '发布设置').click()
    const publishDialog = editor.getByRole('dialog', { name: '发布配置', exact: true })
    await publishDialog.waitFor()
    assert.equal(await publishDialog.locator('[data-check=configured]').innerText(), '4 个')
    assert.equal(await publishDialog.locator('[data-check=verified]').innerText(), '4 个')
    assert.equal(await publishDialog.locator('[data-check=static]').innerText(), '6 个')
    await editor.screenshot({ path: evidence('publish-config-1920') })
    await button(publishDialog, '确认发布').click()
    await editor.getByLabel('分享链接', { exact: true }).waitFor()
    const link = await editor.getByLabel('分享链接', { exact: true }).inputValue()
    assert.ok(link.includes('#'))
    const releaseId = new URL(link).searchParams.get('view')
    await editor.locator('.share').getByRole('button', { name: '关闭', exact: true }).click()

    const viewer = await newPage()
    viewer.setDefaultTimeout(20000)
    await viewer.setViewportSize({ width: 1920, height: 1080 })
    const stream = viewer.waitForResponse((response) =>
      response.url().endsWith('/releases/' + releaseId + '/telemetry'),
    )
    await viewer.goto(link)
    assert.match((await stream).headers()['content-type'], /text\/event-stream/)
    await viewer.locator('.dcim-header .badge').filter({ hasText: '测试环境 · 测试数据' }).waitFor()
    await viewer.locator('footer').filter({ hasText: '已载入 12 / 12' }).waitFor()
    await assertLiveValue(viewer, '18.4')
    const visibleTag = viewer.locator('.model-tag').first()
    const visibleTagName = await visibleTag.locator('span').innerText()
    await visibleTag.click()
    assert.match(await viewer.locator('.dcim-detail h2').innerText(), new RegExp(visibleTagName))
    for (const [name, value] of [
      ['空调机组 AHU-01', '18.4'],
      ['空调机组 AHU-02', '5.8'],
      ['候诊区环境采集器 IAQ-01', '685'],
      ['公共走廊环境采集器 IAQ-02', '52.6'],
    ]) {
      await button(viewer, '全部空间').click()
      await viewer.locator('.dcim-object-list .node').filter({ hasText: name }).click()
      await assertLiveValue(viewer, value)
    }
    assert.equal(await viewer.locator('[data-metric=live] strong').innerText(), '4')
    assert.equal(await viewer.locator('[data-metric=normal] strong').innerText(), '4')
    assert.equal(await viewer.locator('[data-metric=pending] strong').innerText(), '6')
    const manifestUrl = new URL('/api/releases/' + releaseId + '/manifest', link).href
    const manifestResponse = await viewer.request.get(manifestUrl)
    assert.equal(manifestResponse.status(), 200)
    const published = await manifestResponse.json()
    assert.equal(published.name, sceneName)
    assert.equal(published.test, true)
    assert.equal(published.nodes.filter((node) => node.kind !== 'group').length, 10)
    assert.equal(published.nodes.filter((node) => node.kind === 'group').length, 2)
    assert.equal(Object.keys(published.cards).length, 4)
    assert.deepEqual(
      published.cameraBookmarks.map((bookmark) => bookmark.name),
      ['门诊全景', '暖通平台', '候诊公共区域'],
    )
    const originalAhu = published.nodes.find((node) => node.name === '空调机组 AHU-01')
    assert.deepEqual(originalAhu.position, [8, 0.25, -3.9])
    assert.doesNotMatch(
      JSON.stringify(published),
      /TEST-AHU|TEST-IAQ|supplyAirTemperature|fanCurrent|carbonDioxide|relativeHumidity|privateNote|127\.0\.0\.1/,
    )

    await choose(viewer, '空间分组', '暖通平台')
    assert.equal(await viewer.locator('.dcim-object-list .node').count(), 2)
    const search = viewer.getByRole('searchbox', { name: '搜索可见对象', exact: true })
    await search.fill('AHU-02')
    assert.equal(await viewer.locator('.dcim-object-list .node').count(), 1)
    await viewer.locator('.dcim-object-list .node').filter({ hasText: 'AHU-02' }).click()
    await assertLiveValue(viewer, '5.8')
    const beforeFocus = await canvasImage(viewer)
    await viewer.locator('.dcim-object-list .node').filter({ hasText: 'AHU-02' }).dblclick()
    const afterFocus = await canvasImage(viewer)
    assert.ok(!beforeFocus.equals(afterFocus), '双击对象必须实际改变相机以定位')
    await search.press('Escape')
    assert.equal(await search.inputValue(), '')
    await choose(viewer, '空间分组', '全部分组')
    await viewer.getByTitle('默认视角', { exact: true }).click()
    await viewer.locator('.dcim-object-list .node').filter({ hasText: '空调机组 AHU-01' }).click()
    await assertLiveValue(viewer, '18.4')
    const compare = viewer.locator('.dcim-compare')
    await compare.locator('summary').click()
    await button(viewer, '全部空间').click()
    assert.deepEqual(
      await viewer.getByRole('combobox', { name: '对比指标', exact: true }).inputValue(),
      '送风温度 · °C',
    )
    assert.equal(await compare.locator('.comparison-row').count(), 2)
    assert.match(
      await compare.locator('.comparison-row').filter({ hasText: 'AHU-02' }).innerText(),
      /19\.1\s*°C/,
    )
    await choose(viewer, '对比指标', '二氧化碳 · ppm')
    assert.equal(await compare.locator('.comparison-row').count(), 2)
    assert.match(
      await compare.locator('.comparison-row').filter({ hasText: 'IAQ-01' }).innerText(),
      /685\s*ppm/,
    )
    await compare.locator('.comparison-row').filter({ hasText: 'IAQ-02' }).click()
    await assertLiveValue(viewer, '52.6')
    await compare.locator('summary').click()

    const alertStarted = Date.now()
    const alertResponse = await fetch(upstream.url + '/__test__/clinic/devices/TEST-AHU-02', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fanCurrent: 11.6 }),
    })
    assert.equal(alertResponse.status, 200)
    await viewer.locator('.model-tag[data-status=critical]').filter({ hasText: '11.6' }).waitFor()
    const alertLatencyMs = Date.now() - alertStarted
    assert.ok(
      alertLatencyMs <= 4000,
      '实时越限应在轮询周期 + 2 秒内出现，实际 ' + alertLatencyMs + ' ms',
    )
    assert.equal(await viewer.locator('[data-metric=attention] strong').innerText(), '1')
    assert.equal(await viewer.locator('[data-metric=live] strong').innerText(), '4')
    await viewer.locator('.dcim-event-list button').filter({ hasText: 'AHU-02' }).click()
    await assertLiveValue(viewer, '11.6')
    assert.match(await viewer.locator('.dcim-detail .reading').innerText(), /A/)
    await viewer.screenshot({ path: evidence('alert-1920') })

    let response = await fetch(upstream.url + '/__test__/clinic/devices/TEST-IAQ-01', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'missing-co2' }),
    })
    assert.equal(response.status, 200)
    await button(viewer, '全部空间').click()
    await viewer.locator('.dcim-object-list .node').filter({ hasText: 'IAQ-01' }).click()
    await viewer.locator('.dcim-detail .quality[data-quality=no_data]').waitFor()
    assert.equal(await viewer.locator('.dcim-detail .reading').innerText(), '—')
    assert.equal(await viewer.locator('.dcim-detail .status').innerText(), '未知')
    await viewer.screenshot({ path: evidence('no-data-1920') })
    response = await fetch(upstream.url + '/__test__/clinic/devices/TEST-IAQ-01', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'ok', carbonDioxide: 705 }),
    })
    assert.equal(response.status, 200)
    await assertLiveValue(viewer, '705')
    response = await fetch(upstream.url + '/__test__/clinic/devices/TEST-AHU-02', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fanCurrent: 5.8 }),
    })
    assert.equal(response.status, 200)
    await viewer.locator('.dcim-event-list').waitFor({ state: 'detached' })
    assert.equal(await viewer.locator('[data-metric=normal] strong').innerText(), '4')

    response = await fetch(upstream.url + '/__test__/clinic/devices/TEST-AHU-01', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'outage' }),
    })
    assert.equal(response.status, 200)
    await button(viewer, '全部空间').click()
    await viewer.locator('.dcim-object-list .node').filter({ hasText: 'AHU-01' }).click()
    await viewer.locator('.dcim-detail .quality[data-quality=stale]').waitFor()
    assert.equal(await viewer.locator('.dcim-detail .reading').innerText(), '—')
    assert.equal(await viewer.locator('[data-metric=live] strong').innerText(), '0')
    await viewer.screenshot({ path: evidence('upstream-outage-1920') })
    response = await fetch(upstream.url + '/__test__/clinic/devices/TEST-AHU-01', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'ok', supplyAirTemperature: 18.4 }),
    })
    assert.equal(response.status, 200)
    await assertLiveValue(viewer, '18.4')
    assert.equal(await viewer.locator('[data-metric=normal] strong').innerText(), '4')
    const received = await viewer.locator('.dcim-release-meta').innerText()
    app.server.closeAllConnections()
    await viewer.locator('.dcim-detail .quality[data-quality=offline]').waitFor()
    assert.equal(await viewer.locator('.dcim-detail .reading').innerText(), '—')
    assert.equal(await viewer.locator('.dcim-release-meta').innerText(), received)
    await assertLiveValue(viewer, '18.4')

    const beforeStory = await canvasImage(viewer)
    await button(viewer, '汇报演示').click()
    const story = viewer.locator('.dcim-story-controls')
    await story.waitFor()
    assert.equal(await story.locator('.story-title').innerText(), '门诊全景')
    await button(viewer, '下一站').click()
    assert.equal(await story.locator('.story-title').innerText(), '暖通平台')
    await viewer.screenshot({ path: evidence('story-hvac-1920') })
    await button(viewer, '下一站').click()
    assert.equal(await story.locator('.story-title').innerText(), '候诊公共区域')
    assert.equal(await button(viewer, '下一站').isDisabled(), true)
    await button(viewer, '结束演示').click()
    const afterStory = await canvasImage(viewer)
    assert.ok(beforeStory.equals(afterStory), '结束汇报后应恢复进入前相机')

    await viewer.getByTitle('默认视角', { exact: true }).click()
    await settle(viewer)
    const diagnostics = button(viewer, '渲染诊断')
    await diagnostics.click()
    const metrics = await viewer.locator('footer').innerText()
    const faces = Number(metrics.match(/(\d+) 面/)?.[1])
    const drawCalls = Number(metrics.match(/(\d+) Draw Call/)?.[1])
    assert.ok(faces >= 50000 && faces < 80000, metrics)
    assert.ok(drawCalls > 0 && drawCalls < 120, metrics)
    assert.match(metrics, /失败 0/)
    await diagnostics.click()

    await viewer.setViewportSize({ width: 390, height: 844 })
    await settle(viewer)
    assert.equal(await viewer.evaluate(() => document.body.scrollWidth), 390)
    assert.ok(
      await viewer
        .locator('.dcim-shell')
        .evaluate((element) => element.scrollHeight > element.clientHeight),
    )
    assert.ok(
      await viewer.locator('.dcim-object-filters').evaluate((element) => {
        const box = element.getBoundingClientRect()
        return box.left >= 0 && box.right <= innerWidth
      }),
    )
    await viewer.screenshot({ path: evidence('mobile-390'), fullPage: true })
    await viewer.locator('.dcim-detail').scrollIntoViewIfNeeded()
    assert.ok(
      await viewer.locator('.dcim-detail').evaluate((element) => {
        const box = element.getBoundingClientRect()
        return box.left >= 0 && box.right <= innerWidth && box.width > 300
      }),
    )
    await viewer.screenshot({ path: evidence('mobile-detail-390'), fullPage: true })
    await viewer.locator('.dcim-events').evaluate((element) => element.scrollIntoView({ block: 'end' }))
    await settle(viewer)
    await viewer.screenshot({ path: evidence('mobile-events-390'), fullPage: true })
    await viewer.setViewportSize({ width: 1920, height: 1080 })
    await viewer.locator('.dcim-shell').evaluate((element) => {
      element.scrollTop = 0
    })
    await viewer.getByTitle('默认视角', { exact: true }).click()
    await viewer.locator('.dcim-object-list .node').filter({ hasText: 'AHU-01' }).click()
    await assertLiveValue(viewer, '18.4')
    await compare.locator('summary').click()
    await choose(viewer, '对比指标', '送风温度 · °C')
    await button(viewer, '汇报演示').click()
    await story.locator('.story-title').filter({ hasText: '门诊全景' }).waitFor()
    await settle(viewer)
    await viewer.screenshot({ path: evidence('report-1920') })
    await button(viewer, '结束演示').click()

    await selectTree(editor, '空调机组 AHU-01')
    await button(editor, '属性').click()
    await fill(editor, '位置 · mX', 8.5)
    await fill(editor, '实例名称', '空调机组 AHU-01（未发布草稿变更）')
    await button(editor, '保存').click()
    await editor.getByText(/已保存 · r/).waitFor()
    await viewer.reload()
    await viewer.locator('.dcim-title strong').filter({ hasText: sceneName }).waitFor()
    await viewer.locator('footer').filter({ hasText: '已载入 12 / 12' }).waitFor()
    const unchanged = await (await viewer.request.get(manifestUrl)).json()
    assert.equal(unchanged.sceneVersionId, published.sceneVersionId)
    assert.equal(unchanged.nodes.find((node) => node.id === originalAhu.id).name, '空调机组 AHU-01')
    assert.deepEqual(
      unchanged.nodes.find((node) => node.id === originalAhu.id).position,
      [8, 0.25, -3.9],
    )
    await assertLiveValue(viewer, '18.4')
    assert.ok(upstream.calls.length >= 10, '映射、预览和发布必须产生独立真实 HTTP 请求')

    const result = {
      scene: sceneName,
      chrome: viewer.context().browser().version(),
      viewport: ['1920x1080', '390x844'],
      models: { objects: 10, groups: 2, loaded: 12, uniqueGlb: 5, faces, drawCalls, failures: 0 },
      bindings: configurations.map(([node, config]) => ({
        node,
        externalId: config.id,
        field: config.path,
        label: config.label,
        unit: config.unit,
        threshold: config.threshold,
      })),
      source: '独立本地合成 REST fixture；生产配置未写入端点、凭据或分享链接',
      alertLatencyMs,
      checks: [
        '真实 GLB 上传与渲染',
        'UI 命名/变换/分组',
        '四设备真实映射预检',
        '草稿预览与发布',
        '组层搜索与双击定位',
        '同指标同单位比较',
        '越限/缺字段/503/SSE 断开与恢复',
        '三站汇报与视角恢复',
        '1920 与 390 布局',
        '发布后草稿变更隔离',
      ],
      screenshots: [
        'editor-1920',
        'preview-1920',
        'publish-config-1920',
        'alert-1920',
        'no-data-1920',
        'upstream-outage-1920',
        'story-hvac-1920',
        'mobile-390',
        'mobile-detail-390',
        'mobile-events-390',
        'report-1920',
      ].map((name) => evidence(name)),
    }
    writeFileSync('evidence/pe-clinic-result.json', JSON.stringify(result, null, 2))
    console.log(
      'PE15 门诊通用场景',
      JSON.stringify({ faces, drawCalls, alertLatencyMs, upstreamCalls: upstream.calls.length }),
    )
    await viewer.close()
  },
)
