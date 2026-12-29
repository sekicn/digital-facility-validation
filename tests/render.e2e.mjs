import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'vite'
import { browserTest } from './browser.mjs'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'
import { texturedZip } from './textured-fixture.mjs'

process.env.CHROME_BIN ||= '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const shot = (page, name) => page.screenshot({ path: 'evidence/' + name + '.png' })
const settle = (page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )

async function eventually(read, accept, timeout = 6000) {
  const deadline = Date.now() + timeout
  let value
  do {
    value = await read()
    if (accept(value)) return value
    await delay(50)
  } while (Date.now() < deadline)
  return value
}

async function fixture(t, { args = [], mapped = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-render-'))
  const owner = randomUUID()
  const upstream = mapped ? await startTest() : undefined
  const testKey = randomUUID()
  if (upstream) process.env.TEST_KEY = testKey
  const app = await createApp({
    OWNER_KEY: owner,
    STORAGE: dir,
    TEST_ENDPOINT: upstream ? upstream.url + '/devices' : undefined,
    TEST_KEY: testKey,
    POLL_MS: '2000',
  })
  const streams = new Set()
  let telemetryRequests = 0
  app.server.on('request', (request, response) => {
    if (!request.url.endsWith('/telemetry')) return
    telemetryRequests++
    streams.add(response)
    response.on('close', () => streams.delete(response))
  })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    await app.close()
    if (upstream) await new Promise((resolve) => upstream.server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })
  const newPage = await browserTest(t, args)
  async function login() {
    const page = await newPage()
    page.setDefaultTimeout(12000)
    await page.goto(base)
    await page.locator('[type=password]').fill(owner)
    await button(page, '进入工作区').click()
    await page.waitForSelector('main')
    return page
  }
  const workspace = async (page) => {
    const response = await page.request.get(base + '/api/manage/workspace')
    assert.equal(response.status(), 200)
    return response.json()
  }
  return { base, newPage, login, workspace, streams, upstream, testKey, getTelemetryRequests: () => telemetryRequests }
}

async function createMappedRelease(page, base, readWorkspace, withStatic = false) {
  const upload = await page.request.post(base + '/api/manage/assets?name=vessel.glb', {
    headers: { 'X-Studio': '1', 'Content-Type': 'model/gltf-binary' },
    data: readFileSync('packages/test-fixtures/vessel.glb'),
  })
  assert.equal(upload.status(), 200, await upload.text())
  const asset = (await upload.json()).id
  let staticAsset
  if (withStatic) {
    const secondary = await page.request.post(base + '/api/manage/assets?name=配电柜.glb', {
      headers: { 'X-Studio': '1', 'Content-Type': 'model/gltf-binary' },
      data: readFileSync('packages/test-fixtures/配电柜.glb'),
    })
    assert.equal(secondary.status(), 200)
    staticAsset = (await secondary.json()).id
  }
  const workspace = await readWorkspace(page)
  const draft = workspace.draft
  const bindingId = randomUUID()
  draft.nodes = [
    {
      id: randomUUID(),
      assetVersionId: asset,
      name: '实时储罐',
      bindingId,
      position: [0, 0, 0],
      rotationRadiansXYZ: [0, 0, 0],
      scale: [1, 1, 1],
    },
  ]
  if (staticAsset) draft.nodes.push({
    id: randomUUID(),
    assetVersionId: staticAsset,
    name: '静态配电柜',
    bindingId: null,
    position: [3, 0, 0],
    rotationRadiansXYZ: [0, 0, 0],
    scale: [1, 1, 1],
  })
  draft.bindings = [
    {
      id: bindingId,
      deviceInstanceId: randomUUID(),
      sourceVersion: workspace.source,
      externalDeviceId: 'A',
      itemsPath: '/items',
      deviceIdPath: '/id',
      sourceTimestampPath: '/time',
      fieldPath: '/metrics/temperature',
      title: '储罐监测',
      label: '进水温度',
      unit: '°C',
      threshold: 35,
      valueType: 'number',
      maxAgeSeconds: 300,
    },
  ]
  const saved = await page.request.put(base + '/api/manage/draft', {
    headers: { 'X-Studio': '1', 'If-Match': '"' + draft.revision + '"' },
    data: draft,
  })
  assert.equal(saved.status(), 200, await saved.text())
  const stored = await saved.json()
  const published = await page.request.post(base + '/api/manage/publish', {
    headers: { 'X-Studio': '1' },
    data: { revision: stored.revision, scene: stored.sceneId, days: 1 },
  })
  assert.equal(published.status(), 200, await published.text())
  const { id, token } = await published.json()
  return { asset, staticAsset, link: base + '/?view=' + id + '#' + token }
}

async function openViewer(newPage, link, expectModel = true) {
  const page = await newPage()
  page.setDefaultTimeout(12000)
  await page.goto(link)
  await page.locator('.reading').filter({ hasText: '24.1' }).waitFor()
  await page.locator('.quality[data-quality=live]').waitFor()
  if (expectModel) await page.locator('footer').filter({ hasText: '已载入 1 / 1' }).waitFor()
  return page
}

async function createTemplate(page, key, title) {
  await page.getByTitle('场景管理').click()
  const response = page.waitForResponse(
    (item) => item.url().endsWith('/api/manage/templates/' + key) && item.request().method() === 'POST',
  )
  await button(page, key === 'room' ? '使用机房模板' : '使用泵站模板').click()
  assert.equal((await response).status(), 200)
  await page.waitForFunction((value) => document.querySelector('.title')?.value === value, title)
  await page.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
  await settle(page)
}

async function switchScene(page, name) {
  await page.getByTitle('场景管理').click()
  const response = page.waitForResponse(
    (item) => item.url().includes('/api/manage/workspace?scene=') && item.request().method() === 'GET',
  )
  await button(page, name).click()
  assert.equal((await response).status(), 200)
  await page.waitForFunction((value) => document.querySelector('.title')?.value === value, name)
  await page.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
  await settle(page)
}

function failureCount(text) {
  return Number(text.match(/失败 (\d+)/)?.[1] ?? 0)
}

let engineBundle
async function sharedEngineBundle() {
  engineBundle ??= (async () => {
    const result = await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        write: false,
        minify: false,
        lib: {
          entry: resolve('packages/scene-engine/index.ts'),
          name: 'SceneEngine',
          formats: ['iife'],
        },
      },
    })
    const output = Array.isArray(result) ? result[0].output : result.output
    return output.find((item) => item.type === 'chunk').code
  })()
  return engineBundle
}

test('AC-21 禁用 WebGL 时编辑器保留对象属性并明确禁用画布工具', { timeout: 45000 }, async (t) => {
  const f = await fixture(t, { args: ['--disable-webgl'] })
  const page = await f.login()
  await page.locator('.problem').filter({ hasText: '三维初始化失败' }).waitFor()
  await page.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  await page.getByTitle('加入场景 · vessel.glb').click()
  await page.getByLabel('实例名称', { exact: true }).fill('无 WebGL 仍可编辑')
  for (const [label, value] of [
    ['位置 · mX', 2.5],
    ['缩放Y', 1.5],
  ]) {
    await page.getByLabel(label, { exact: true }).fill(String(value))
    await page.keyboard.press('Tab')
  }
  assert.equal(await page.locator('.tree-row .node').innerText(), '无 WebGL 仍可编辑')
  assert.equal(await page.locator('.tools').evaluate((element) => element.inert), true)
  assert.equal(await page.getByTitle('+Y 顶视', { exact: true }).isDisabled(), true)
  assert.equal(await page.locator('.render canvas').count(), 0)
  assert.equal(failureCount(await page.locator('footer').innerText()), 0, '渲染器失败不是资产加载失败')
  await button(page, '保存').click()
  await page.getByText(/已保存 · r/).waitFor()
  const { draft } = await f.workspace(page)
  assert.equal(draft.nodes[0].name, '无 WebGL 仍可编辑')
  assert.deepEqual(draft.nodes[0].position, [2.5, 0, 0])
  assert.deepEqual(draft.nodes[0].scale, [1, 1.5, 1])
  await shot(page, 'render-no-webgl-editor')
})

test('AC-21 禁用 WebGL 的发布 Viewer 保留对象列表和真实 REST 映射', { timeout: 60000 }, async (t) => {
  const f = await fixture(t, { args: ['--disable-webgl'], mapped: true })
  const editor = await f.login()
  const { link } = await createMappedRelease(editor, f.base, f.workspace)
  await editor.close()
  const viewer = await openViewer(f.newPage, link, false)
  assert.equal((await viewer.locator('.node').innerText()).replace(/\s+/g, ' '), '实时储罐 实时')
  await viewer.locator('.problem').filter({ hasText: '三维初始化失败' }).waitFor()
  assert.equal(await viewer.locator('.reading').innerText(), '24.1 °C')
  assert.equal(await viewer.locator('.render canvas').count(), 0)
  assert.equal(failureCount(await viewer.locator('footer').innerText()), 0)
  await shot(viewer, 'render-no-webgl-viewer')
})

test('PE20 WebGL 初始化异常保留数据并仅在手动操作后重试', { timeout: 60000 }, async (t) => {
  const f = await fixture(t, { mapped: true })
  const editor = await f.login()
  const { link } = await createMappedRelease(editor, f.base, f.workspace)
  await editor.close()
  const viewer = await f.newPage()
  viewer.setDefaultTimeout(12000)
  let navigations = 0
  viewer.on('request', request => { if (request.isNavigationRequest()) navigations++ })
  await viewer.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      if (['webgl', 'webgl2', 'experimental-webgl'].includes(type) && !sessionStorage.getItem('pe20-allow-webgl')) return null
      return original.call(this, type, ...args)
    }
  })
  await viewer.goto(link)
  await viewer.locator('.quality[data-quality=live]').waitFor()
  await viewer.locator('.problem').filter({ hasText: '三维初始化失败' }).waitFor()
  assert.equal(await viewer.locator('.reading').innerText(), '24.1 °C')
  assert.equal(await viewer.locator('.render canvas').count(), 0)
  assert.equal(navigations, 1, '初始化失败不得自动重载')
  await shot(viewer, 'pe20-webgl-init-fallback-1440')
  await viewer.evaluate(() => sessionStorage.setItem('pe20-allow-webgl', '1'))
  await button(viewer, '刷新并重试 3D').click()
  await viewer.locator('footer[data-render-state=ready]').filter({ hasText: '已载入 1 / 1' }).waitFor()
  assert.equal(await viewer.locator('.render canvas').count(), 1)
  assert.equal(await viewer.locator('.reading').innerText(), '24.1 °C')
  await delay(700)
  assert.equal(navigations, 2, '只允许一次手动重载')
  await viewer.close()
})

test('PE20 真实 WebGL 上下文丢失后手动恢复，保留数据、选中和 SSE', { timeout: 60000 }, async (t) => {
  const f = await fixture(t, { mapped: true })
  const editor = await f.login()
  const { link } = await createMappedRelease(editor, f.base, f.workspace)
  await editor.close()
  const viewer = await openViewer(f.newPage, link)
  assert.equal(f.streams.size, 1)
  const writes = []
  viewer.on('request', request => {
    if (request.url().includes('/api/') && !['GET', 'HEAD'].includes(request.method())) writes.push(request.url())
  })
  await viewer.emulateMedia({ reducedMotion: 'no-preference' })
  await button(viewer, '开始巡航').click()
  await button(viewer, '暂停巡航').waitFor()
  const lost = await viewer.evaluate(() => {
    const canvas = document.querySelector('.render canvas')
    const gl = canvas.getContext('webgl2')
    const extension = gl.getExtension('WEBGL_lose_context')
    if (!extension) return false
    extension.loseContext()
    return true
  })
  assert.equal(lost, true, '真实 Chrome 必须提供 WEBGL_lose_context')
  await viewer.locator('.problem').filter({ hasText: '三维上下文中断' }).waitFor()
  assert.equal((await viewer.locator('.node').innerText()).replace(/\s+/g, ' '), '实时储罐 实时')
  assert.equal(await viewer.locator('.reading').innerText(), '24.1 °C')
  assert.equal(await viewer.locator('.quality').getAttribute('data-quality'), 'live')
  assert.equal(await viewer.locator('.tools').evaluate((element) => element.inert), true)
  assert.equal(await viewer.locator('.render canvas').evaluate(element => getComputedStyle(element).visibility), 'hidden')
  assert.equal(failureCount(await viewer.locator('footer').innerText()), 0)
  assert.equal(f.streams.size, 1, '画布失效不得重建遥测连接')
  assert.equal(await button(viewer, '开始巡航').getAttribute('aria-pressed'), 'false')
  await shot(viewer, 'pe20-context-lost-1440')
  const changed = await fetch(f.upstream.url + '/__test__/devices/A', {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + f.testKey }, body: JSON.stringify({ temperature: 39.5 }),
  })
  assert.equal(changed.status, 200)
  await viewer.locator('.reading').filter({ hasText: '39.5' }).waitFor()
  await viewer.locator('.dcim-event-list button').filter({ hasText: '实时储罐' }).waitFor()
  assert.equal(await viewer.locator('.quality').getAttribute('data-quality'), 'live')
  const telemetryBeforeRestore = f.getTelemetryRequests()
  await button(viewer, '恢复 3D 显示').click()
  await viewer.locator('footer[data-render-state=ready]').filter({ hasText: '已载入 1 / 1' }).waitFor()
  assert.equal(await viewer.locator('.problem').count(), 0)
  assert.equal(await viewer.locator('.render canvas').count(), 1)
  assert.equal(await viewer.locator('.render canvas').evaluate(element => getComputedStyle(element).visibility), 'visible')
  assert.equal(await viewer.locator('.dcim-detail h2').innerText(), '实时储罐')
  assert.equal(await viewer.locator('.reading').innerText(), '39.5 °C')
  assert.equal(await viewer.locator('.tools').evaluate(element => element.inert), false)
  assert.equal(await button(viewer, '开始巡航').getAttribute('aria-pressed'), 'false')
  assert.equal(f.getTelemetryRequests(), telemetryBeforeRestore)
  assert.equal(f.streams.size, 1)
  assert.deepEqual(writes, [])
  const restored = await fetch(f.upstream.url + '/__test__/devices/A', {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + f.testKey }, body: JSON.stringify({ temperature: 24.1 }),
  })
  assert.equal(restored.status, 200)
  await viewer.locator('.reading').filter({ hasText: '24.1' }).waitFor()
  await viewer.setViewportSize({ width: 390, height: 844 })
  assert.equal(await viewer.evaluate(() => document.body.scrollWidth), 390)
  await shot(viewer, 'pe20-context-restored-390')
  await viewer.close()
  assert.equal(
    await eventually(
      () => f.streams.size,
      (size) => size === 0,
    ),
    0,
  )
})

test('PE20 编辑器上下文恢复不丢未保存草稿', { timeout: 60000 }, async (t) => {
  const f = await fixture(t)
  const page = await f.login()
  await page.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  await page.getByTitle('加入场景 · vessel.glb').click()
  await page.route('**/api/manage/draft', route => route.abort())
  await page.getByLabel('场景名', { exact: true }).fill('PE20 未保存草稿')
  await page.getByText('保存失败', { exact: true }).waitFor()
  await settle(page)
  const beforeRestore = await page.locator('.render canvas').screenshot()
  const lost = await page.evaluate(() => {
    const canvas = document.querySelector('.render canvas')
    const extension = canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')
    if (!extension) return false
    extension.loseContext()
    return true
  })
  assert.equal(lost, true)
  await page.locator('.problem').filter({ hasText: '三维上下文中断' }).waitFor()
  await button(page, '恢复 3D 显示').click()
  await page.locator('footer[data-render-state=ready]').filter({ hasText: '已载入 1 / 1' }).waitFor()
  assert.equal(await page.getByLabel('场景名', { exact: true }).inputValue(), 'PE20 未保存草稿')
  assert.equal(await page.locator('.render canvas').count(), 1)
  await settle(page)
  assert.ok(beforeRestore.equals(await page.locator('.render canvas').screenshot()), '恢复必须保留相机、模型和选中状态')
  await page.unroute('**/api/manage/draft')
  await page.close()
})

test('AC-21 同一 assetVersionId 的多个失败实例只计一个失败资产', { timeout: 60000 }, async (t) => {
  const f = await fixture(t)
  const page = await f.login()
  await page.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  for (const name of ['实例 A', '实例 B']) {
    await page.getByTitle('加入场景 · vessel.glb').click()
    await page.getByLabel('实例名称', { exact: true }).fill(name)
  }
  await button(page, '保存').click()
  await page.getByText(/已保存 · r/).waitFor()
  const { draft } = await f.workspace(page)
  const asset = draft.nodes[0].assetVersionId
  await page.route('**/api/manage/assets/' + asset, (route) =>
    route.fulfill({ status: 500, contentType: 'text/plain', body: 'model unavailable' }),
  )
  await page.reload()
  await page.locator('.problem').filter({ hasText: '无法载入' }).waitFor()
  await settle(page)
  assert.equal(failureCount(await page.locator('footer').innerText()), 1)
  await page.unroute('**/api/manage/assets/' + asset)
  await button(page, '重试失败模型').click()
  await page.locator('footer[data-asset-state=ready]').filter({ hasText: '已载入 2 / 2' }).waitFor()
  assert.equal(failureCount(await page.locator('footer').innerText()), 0)
})

test('AC-21 移除失败资产后 sync 将失败计数重算为零', { timeout: 60000 }, async (t) => {
  const f = await fixture(t)
  const page = await f.login()
  await page.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  await page.getByTitle('加入场景 · vessel.glb').click()
  await button(page, '保存').click()
  await page.getByText(/已保存 · r/).waitFor()
  const { draft } = await f.workspace(page)
  const asset = draft.nodes[0].assetVersionId
  await page.route('**/api/manage/assets/' + asset, (route) =>
    route.fulfill({ status: 500, contentType: 'text/plain', body: 'model unavailable' }),
  )
  await page.reload()
  await page.locator('.problem').filter({ hasText: '无法载入' }).waitFor()
  assert.equal(failureCount(await page.locator('footer').innerText()), 1)
  await button(page, '移除实例').click()
  await page.getByRole('dialog', { name: '移除实例及相关热点？', exact: true }).getByRole('button', { name: '确认移除', exact: true }).click()
  await page.locator('.tree-row .node').waitFor({ state: 'detached' })
  await settle(page)
  assert.equal(failureCount(await page.locator('footer').innerText()), 0)
})

test('PE19 加载中、部分资产失败、实时告警与定点重试恢复', { timeout: 60000 }, async (t) => {
  const f = await fixture(t, { mapped: true })
  const editor = await f.login()
  const { link, asset } = await createMappedRelease(editor, f.base, f.workspace, true)
  await editor.close()
  const viewer = await f.newPage()
  viewer.setDefaultTimeout(12000)
  await viewer.setViewportSize({ width: 1440, height: 900 })
  const writes = []
  viewer.on('request', request => {
    if (request.url().includes('/api/') && !['GET', 'HEAD'].includes(request.method())) writes.push(request.url())
  })
  await viewer.route('**/api/releases/*/models/' + asset, async route => {
    await delay(1200)
    await route.fulfill({ status: 500, contentType: 'text/plain', body: 'temporary model failure' })
  })
  await viewer.goto(link)
  await viewer.locator('.quality[data-quality=live]').waitFor()
  await viewer.locator('.asset-status[data-state=loading]').waitFor()
  await viewer.locator('.asset-status[data-state=partial]').waitFor()
  await viewer.locator('footer').filter({ hasText: '已载入 1 / 2' }).waitFor()
  assert.equal(failureCount(await viewer.locator('footer').innerText()), 1)
  assert.equal(await viewer.locator('.dcim-detail .reading').innerText(), '24.1 °C')
  const failureText = await viewer.locator('.asset-status').innerText()
  assert.match(failureText, /部分模型[\s\S]*实时读数和告警[\s\S]*重试/)
  assert.doesNotMatch(failureText, /https?:|\/api\//)
  await shot(viewer, 'pe19-asset-partial-failure-1440')
  const changed = await fetch(f.upstream.url + '/__test__/devices/A', {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + f.testKey }, body: JSON.stringify({ temperature: 39.5 }),
  })
  assert.equal(changed.status, 200)
  await viewer.locator('.dcim-detail .reading').filter({ hasText: '39.5' }).waitFor()
  assert.equal(await viewer.locator('.quality').getAttribute('data-quality'), 'live')
  await viewer.locator('.dcim-event-list button').filter({ hasText: '实时储罐' }).waitFor()
  const restored = await fetch(f.upstream.url + '/__test__/devices/A', {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + f.testKey }, body: JSON.stringify({ temperature: 24.1 }),
  })
  assert.equal(restored.status, 200)
  await viewer.locator('.dcim-detail .reading').filter({ hasText: '24.1' }).waitFor()
  const writesBeforeRetry = writes.length
  await viewer.unroute('**/api/releases/*/models/' + asset)
  await button(viewer, '重试失败模型').click()
  await viewer.locator('footer[data-asset-state=ready]').filter({ hasText: '已载入 2 / 2' }).waitFor()
  assert.doesNotMatch(await viewer.locator('.diagnostics-toggle').innerText(), /失败/)
  assert.equal(await viewer.locator('.problem').count(), 0)
  assert.equal(await viewer.locator('.dcim-detail h2').innerText(), '实时储罐')
  assert.equal(writes.length, writesBeforeRetry, '重试不得产生新的写请求')
  await shot(viewer, 'pe19-asset-recovered-1440')
  await viewer.close()
})

test('PE19 390 全部模型失败仍可使用合法列表，恢复后无横向溢出', { timeout: 60000 }, async (t) => {
  const f = await fixture(t, { mapped: true })
  const editor = await f.login()
  const { link } = await createMappedRelease(editor, f.base, f.workspace, true)
  await editor.close()
  const viewer = await f.newPage()
  viewer.setDefaultTimeout(12000)
  await viewer.setViewportSize({ width: 390, height: 844 })
  await viewer.route('**/api/releases/*/models/*', route => route.fulfill({ status: 500, body: 'all models unavailable' }))
  await viewer.goto(link)
  await viewer.locator('.asset-status[data-state=failed]').waitFor()
  await viewer.locator('footer').filter({ hasText: '已载入 0 / 2' }).waitFor()
  await viewer.locator('.quality[data-quality=live]').waitFor()
  assert.equal(await viewer.locator('.reading').innerText(), '24.1 °C')
  assert.equal(await viewer.locator('.quality').getAttribute('data-quality'), 'live')
  assert.equal(await viewer.evaluate(() => document.body.scrollWidth), 390)
  assert.ok(await viewer.locator('.asset-status').evaluate(element => element.getBoundingClientRect().width >= 320), '390 失败提示应保持可读宽度')
  await shot(viewer, 'pe19-asset-all-failed-390')
  await viewer.unroute('**/api/releases/*/models/*')
  await button(viewer, '重试失败模型').click()
  await viewer.locator('footer[data-asset-state=ready]').filter({ hasText: '已载入 2 / 2' }).waitFor()
  assert.doesNotMatch(await viewer.locator('.diagnostics-toggle').innerText(), /失败/)
  await shot(viewer, 'pe19-asset-recovered-390')
  await viewer.close()
})

test('PE19 资产重试保留编辑草稿和选中对象', { timeout: 60000 }, async (t) => {
  const f = await fixture(t)
  const page = await f.login()
  await page.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  await page.getByTitle('加入场景 · vessel.glb').click()
  await button(page, '保存').click()
  await page.getByText(/已保存 · r/).waitFor()
  const { draft } = await f.workspace(page)
  const asset = draft.nodes[0].assetVersionId
  let writes = 0
  await page.route('**/api/manage/draft', route => { writes++; return route.abort() })
  await page.getByLabel('场景名', { exact: true }).fill('PE19 未保存编辑草稿')
  await page.getByText('保存失败', { exact: true }).waitFor()
  await page.route('**/api/manage/assets/' + asset, route => route.fulfill({ status: 500, body: 'editor model failure' }))
  page.on('dialog', dialog => dialog.accept())
  await page.reload()
  await page.locator('.asset-status[data-state=failed]').waitFor()
  await button(page, '恢复草稿').click()
  assert.equal(await page.getByLabel('场景名', { exact: true }).inputValue(), 'PE19 未保存编辑草稿')
  await page.getByText('保存失败', { exact: true }).waitFor()
  const beforeRetry = writes
  await page.unroute('**/api/manage/assets/' + asset)
  await button(page, '重试失败模型').click()
  await page.locator('footer[data-asset-state=ready]').filter({ hasText: '已载入 1 / 1' }).waitFor()
  assert.equal(failureCount(await page.locator('footer').innerText()), 0)
  assert.equal(await page.getByLabel('场景名', { exact: true }).inputValue(), 'PE19 未保存编辑草稿')
  assert.equal(writes, beforeRetry)
  await page.unroute('**/api/manage/draft')
  await page.close()
})

test('AC-22 场景往返恢复各自默认相机', { timeout: 60000 }, async (t) => {
  const f = await fixture(t)
  const page = await f.login()
  await createTemplate(page, 'pump', '循环水泵站')
  const expected = await page.locator('.render canvas').screenshot()
  await createTemplate(page, 'room', '小型机房')
  await page.locator('.standard-views summary').click()
  await button(page, '顶视').click()
  await settle(page)
  await shot(page, 'render-room-top')
  await switchScene(page, '循环水泵站')
  const actual = await page.locator('.render canvas').screenshot()
  await shot(page, 'render-pump-default')
  assert.ok(expected.equals(actual), '泵站不应沿用它场景修改后的相机')
})

test('AC-22 共享引擎按引用释放纹理并在 dispose 取消加载、帧和监听', { timeout: 60000 }, async (t) => {
  const f = await fixture(t)
  const page = await f.login()
  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  const upload = await page.request.post(f.base + '/api/manage/assets?name=textured.zip', {
    headers: { 'X-Studio': '1', 'Content-Type': 'application/zip' },
    data: texturedZip(),
  })
  assert.equal(upload.status(), 200, await upload.text())
  const asset = (await upload.json()).id
  await page.evaluate(() => document.querySelector('#app').__vue_app__.unmount())
  await page.route(f.base + '/__engine_test__.js', async (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: await sharedEngineBundle() }),
  )
  await page.addScriptTag({ url: f.base + '/__engine_test__.js' })
  const nodes = [randomUUID(), randomUUID()].map((id, index) => ({
    id,
    assetVersionId: asset,
    name: '共享纹理 ' + index,
    bindingId: null,
    position: [index * 2, 0, 0],
    rotationRadiansXYZ: [0, 0, 0],
    scale: [1, 1, 1],
  }))
  await page.evaluate(() => {
    const host = document.createElement('div')
    host.style.cssText = 'width:640px;height:480px'
    host.id = 'engine-test'
    document.body.append(host)
    const nativeRaf = requestAnimationFrame.bind(window)
    const nativeCancel = cancelAnimationFrame.bind(window)
    const frames = new Set()
    window.requestAnimationFrame = (callback) => {
      const id = nativeRaf((time) => {
        frames.delete(id)
        callback(time)
      })
      frames.add(id)
      return id
    }
    window.cancelAnimationFrame = (id) => {
      frames.delete(id)
      nativeCancel(id)
    }
    window.__engineTest = { frames, notifications: [], loaded: [], stats: [] }
    const state = window.__engineTest
    state.engine = SceneEngine.createEngine(
      host,
      { eye: [6, 5, 8], target: [0, 1, 0] },
      (id) => '/api/manage/assets/' + id,
      () => {},
      (message) => state.notifications.push(message),
      (count) => state.loaded.push(count),
      undefined,
      (faces, calls, geometries, textures) => state.stats.push({ faces, calls, geometries, textures }),
    )
  })
  await page.waitForFunction(() => window.__engineTest.stats.length > 0)
  const baseline = await page.evaluate(() => window.__engineTest.stats.at(-1))
  await page.evaluate((value) => window.__engineTest.engine.sync(value), nodes)
  await page.waitForFunction(() => window.__engineTest.loaded.at(-1) === 2)
  await settle(page)
  const loaded = await page.evaluate(() => window.__engineTest.stats.at(-1))
  assert.ok(loaded.geometries > baseline.geometries)
  assert.ok(loaded.textures >= baseline.textures + 2)
  assert.equal(
    await page.evaluate(() => {
      const state = window.__engineTest
      const textures = new Set()
      for (const root of state.engine.roots.values()) {
        let textured = false
        root.traverse((object) => {
          if (object.isMesh && object.material.map?.isTexture) {
            textured = true
            textures.add(object.material.map)
          }
        })
        if (!textured) return false
      }
      state.disposals = []
      for (const texture of textures)
        texture.addEventListener('dispose', () => state.disposals.push('texture'))
      return true
    }),
    true,
    '真实内嵌贴图必须进入共享材质',
  )
  await page.evaluate((value) => window.__engineTest.engine.sync(value), [nodes[0]])
  await page.waitForFunction(() => window.__engineTest.loaded.at(-1) === 1)
  await page.evaluate(() => window.__engineTest.engine.sync([]))
  await page.waitForFunction(() => window.__engineTest.loaded.at(-1) === 0)
  await settle(page)
  const released = await page.evaluate(() => window.__engineTest.stats.at(-1))
  assert.deepEqual(
    released,
    { ...baseline, textures: baseline.textures + 1 },
    '模型资源应释放，仅保留 Three.js 共享 DFG LUT',
  )
  assert.deepEqual(await page.evaluate(() => window.__engineTest.disposals), ['texture'])
  console.log(
    'AC-22 共享引擎资源采样',
    JSON.stringify({ baseline, loaded, released, textureDisposals: 1 }),
  )
  await page.evaluate(() => window.__engineTest.engine.dispose())
  await page.waitForFunction(() =>
    window.__engineTest.engine.canvas.getContext('webgl2').isContextLost(),
  )
  assert.equal(await page.locator('#engine-test canvas').count(), 0)
  assert.equal(await page.evaluate(() => window.__engineTest.frames.size), 0)

  let unblock
  const blocked = new Promise((resolve) => (unblock = resolve))
  t.after(() => unblock())
  const modelRequested = Promise.withResolvers()
  const failedRequests = []
  page.on('requestfailed', (request) => {
    if (request.url().endsWith('/api/manage/assets/' + asset))
      failedRequests.push(request.failure()?.errorText)
  })
  await page.route('**/api/manage/assets/' + asset, async (route) => {
    modelRequested.resolve()
    await blocked
    await route.continue().catch(() => {})
  })
  await page.evaluate((node) => {
    const host = document.createElement('div')
    host.style.cssText = 'width:640px;height:480px'
    host.id = 'engine-abort-test'
    document.body.append(host)
    const previous = window.__engineTest
    previous.notifications.length = 0
    previous.engine = SceneEngine.createEngine(
      host,
      { eye: [6, 5, 8], target: [0, 1, 0] },
      (id) => '/api/manage/assets/' + id,
      () => {},
      (message) => previous.notifications.push(message),
      (count) => previous.loaded.push(count),
    )
    previous.engine.sync([node])
  }, nodes[0])
  await modelRequested.promise
  await page.evaluate(() => window.__engineTest.engine.dispose())
  unblock()
  await delay(200)
  assert.equal(await page.locator('#engine-abort-test canvas').count(), 0)
  assert.equal(await page.evaluate(() => window.__engineTest.engine.roots.size), 0)
  assert.equal(await page.evaluate(() => window.__engineTest.frames.size), 0)
  assert.deepEqual(await page.evaluate(() => window.__engineTest.notifications), [])
  assert.ok(failedRequests.some((message) => message.includes('ERR_ABORTED')))
  await page.evaluate(() => {
    const state = window.__engineTest
    state.engine.canvas.dispatchEvent(new Event('webglcontextlost'))
  })
  assert.deepEqual(await page.evaluate(() => window.__engineTest.notifications), [])
  assert.deepEqual(consoleErrors, [], '真实贴图加载和释放不得产生控制台错误')
})

test('AC-22 20 次共享引擎压力循环保留并验证每个旧 GL 上下文', { timeout: 120000 }, async (t) => {
  const f = await fixture(t)
  const page = await f.login()
  const createScene = async (key) => {
    const response = await page.request.post(f.base + '/api/manage/templates/' + key, {
      headers: { 'X-Studio': '1' },
      data: {},
    })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  const scenes = [await createScene('room'), await createScene('pump')]
  await page.evaluate(() => document.querySelector('#app').__vue_app__.unmount())
  await page.route(f.base + '/__engine_test__.js', async (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: await sharedEngineBundle() }),
  )
  await page.addScriptTag({ url: f.base + '/__engine_test__.js' })
  let modelRequests = 0
  page.on('request', (request) => {
    if (
      request.method() === 'GET' &&
      /\/api\/manage\/assets\/[a-f0-9-]{36}$/.test(new URL(request.url()).pathname)
    )
      modelRequests++
  })
  await page.evaluate(() => {
    const nativeRaf = requestAnimationFrame.bind(window)
    const nativeCancel = cancelAnimationFrame.bind(window)
    const frames = new Set()
    window.requestAnimationFrame = (callback) => {
      const id = nativeRaf((time) => {
        frames.delete(id)
        callback(time)
      })
      frames.add(id)
      return id
    }
    window.cancelAnimationFrame = (id) => {
      frames.delete(id)
      nativeCancel(id)
    }
    const state = { records: [], frames }
    window.__engineStress = state
    state.dispose = (record) => {
      for (const root of record.engine.roots.values())
        root.traverse((object) => {
          if (!object.isMesh && !object.isLine) return
          const geometry = object.geometry
          record.geometries.add(geometry)
          geometry.addEventListener('dispose', () => record.geometryDisposals.add(geometry))
          for (const material of [object.material].flat())
            for (const value of Object.values(material))
              if (value?.isTexture) {
                record.textures.add(value)
                value.addEventListener('dispose', () => record.textureDisposals.add(value))
              }
        })
      record.engine.dispose()
      record.disposed = true
      record.disposedLoadCount = record.loadHistory.length
      record.disposedNotificationCount = record.notifications.length
      record.host.remove()
    }
  })
  for (let index = 0; index < 20; index++) {
    const abortEarly = index % 2 === 1
    await page.evaluate(
      ({ scene, index, abortEarly }) => {
        const state = window.__engineStress
        const host = document.createElement('div')
        host.style.cssText = 'width:640px;height:480px'
        document.body.append(host)
        const record = {
          index,
          host,
          loadHistory: [],
          notifications: [],
          geometries: new Set(),
          geometryDisposals: new Set(),
          textures: new Set(),
          textureDisposals: new Set(),
          disposed: false,
        }
        record.engine = SceneEngine.createEngine(
          host,
          scene.defaultCamera,
          (id) => '/api/manage/assets/' + id,
          () => {},
          (message) => record.notifications.push(message),
          (count) => record.loadHistory.push(count),
        )
        record.canvas = record.engine.canvas
        record.context = record.canvas.getContext('webgl2')
        state.records.push(record)
        record.engine.sync(scene.nodes)
        if (abortEarly) state.dispose(record)
      },
      { scene: scenes[index % 2], index, abortEarly },
    )
    if (!abortEarly) {
      await page.waitForFunction(
        (index) => window.__engineStress.records[index].loadHistory.at(-1) === 3,
        index,
      )
      await settle(page)
      await page.evaluate((index) => {
        const state = window.__engineStress
        state.dispose(state.records[index])
      }, index)
    }
    await page.waitForFunction((index) => {
      const record = window.__engineStress.records[index]
      return (
        record.geometryDisposals.size === record.geometries.size &&
        record.textureDisposals.size === record.textures.size
      )
    }, index)
    await delay(100)
    const current = await page.evaluate((index) => {
      const state = window.__engineStress
      const record = state.records[index]
      return {
        contextLost: record.context.isContextLost(),
        roots: record.engine.roots.size,
        canvasConnected: record.canvas.isConnected,
        pendingFrames: state.frames.size,
        callbacksStable:
          record.loadHistory.length === record.disposedLoadCount &&
          record.notifications.length === record.disposedNotificationCount,
        loadedCount: record.loadHistory.at(-1) ?? 0,
        notifications: record.notifications.length,
        geometries: [record.geometryDisposals.size, record.geometries.size],
        textures: [record.textureDisposals.size, record.textures.size],
      }
    }, index)
    const { geometries, textures, ...lifecycle } = current
    assert.deepEqual(
      lifecycle,
      {
        contextLost: true,
        roots: 0,
        canvasConnected: false,
        pendingFrames: 0,
        callbacksStable: true,
        loadedCount: 0,
        notifications: 0,
      },
      '第 ' + (index + 1) + ' 次 createEngine/sync/dispose 必须释放旧上下文和回调',
    )
    assert.equal(geometries[0], geometries[1], '第 ' + (index + 1) + ' 次模型 geometry 必须全部 dispose')
    assert.equal(textures[0], textures[1], '第 ' + (index + 1) + ' 次模型 texture 必须全部 dispose')
  }
  await delay(300)
  const summary = await page.evaluate(() => {
    const state = window.__engineStress
    const records = state.records
    return {
      cycles: records.length,
      contextsLost: records.filter((record) => record.context.isContextLost()).length,
      rootsRemaining: records.reduce((sum, record) => sum + record.engine.roots.size, 0),
      canvasesConnected: records.filter((record) => record.canvas.isConnected).length,
      callbacksStable: records.filter(
        (record) =>
          record.loadHistory.length === record.disposedLoadCount &&
          record.notifications.length === record.disposedNotificationCount,
      ).length,
      loadedCounts: records.map((record) => record.loadHistory.at(-1) ?? 0),
      geometries: records.reduce((sum, record) => sum + record.geometries.size, 0),
      geometryDisposals: records.reduce((sum, record) => sum + record.geometryDisposals.size, 0),
      textures: records.reduce((sum, record) => sum + record.textures.size, 0),
      textureDisposals: records.reduce((sum, record) => sum + record.textureDisposals.size, 0),
      pendingFrames: state.frames.size,
    }
  })
  assert.equal(summary.cycles, 20)
  assert.equal(summary.contextsLost, 20)
  assert.equal(summary.rootsRemaining, 0)
  assert.equal(summary.canvasesConnected, 0)
  assert.equal(summary.callbacksStable, 20)
  assert.ok(summary.loadedCounts.every((count) => count === 0))
  assert.equal(summary.geometries, summary.geometryDisposals)
  assert.equal(summary.textures, summary.textureDisposals)
  assert.equal(summary.pendingFrames, 0)
  console.log('AC-22 旧引擎压力采样', JSON.stringify({ ...summary, modelRequests }))
})

test('AC-22 每次预览仅一条 SSE，退出后连接和重试均清理', { timeout: 60000 }, async (t) => {
  const f = await fixture(t, { mapped: true })
  const page = await f.login()
  await createMappedRelease(page, f.base, f.workspace)
  await page.reload()
  await page.locator('footer').filter({ hasText: '已载入 1 / 1' }).waitFor()
  let requests = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/telemetry')) requests++
  })
  for (let index = 0; index < 4; index++) {
    await button(page, '预览').click()
    await page.locator('.reading').filter({ hasText: '24.1' }).waitFor()
    assert.equal(requests, index + 1)
    assert.equal(f.streams.size, 1)
    const deleted = page.waitForResponse(
      (response) =>
        response.url().includes('/api/manage/previews/') && response.request().method() === 'DELETE',
    )
    await button(page, '退出预览').click()
    assert.equal((await deleted).status(), 204)
    await page.locator('.tree-row .node').waitFor()
    assert.equal(
      await eventually(
        () => f.streams.size,
        (size) => size === 0,
      ),
      0,
    )
    await delay(250)
    assert.equal(requests, index + 1, '退出后不得重连或遗留第二条流')
  }
  await delay(1400)
  assert.deepEqual(
    { browser: requests, active: f.streams.size, server: f.getTelemetryRequests() },
    { browser: 4, active: 0, server: 4 },
    '最后退出跨过首次 1000ms 重试点后仍不得重连或残留连接',
  )
  console.log(
    'AC-22 最后预览退出静默窗口',
    JSON.stringify({ quietMs: 1400, browser: requests, active: f.streams.size }),
  )
})

test('AC-22 机房与泵站往返 20 次无旧对象、加载或资源增长', { timeout: 240000 }, async (t) => {
  const f = await fixture(t)
  const page = await f.login()
  let modelRequests = 0
  const telemetryRequests = []
  const telemetryClosed = []
  page.on('request', (request) => {
    if (request.url().endsWith('/telemetry')) telemetryRequests.push(request.url())
    if (
      request.method() === 'GET' &&
      /\/api\/manage\/assets\/[a-f0-9-]{36}$/.test(new URL(request.url()).pathname)
    )
      modelRequests++
  })
  for (const event of ['requestfinished', 'requestfailed'])
    page.on(event, (request) => {
      if (request.url().endsWith('/telemetry')) telemetryClosed.push(event)
    })
  await createTemplate(page, 'room', '小型机房')
  await createTemplate(page, 'pump', '循环水泵站')
  const expectedNames = {
    小型机房: ['机架 A', '机架 B', '配电柜'],
    循环水泵站: ['循环泵 A', '循环泵 B', '供水管'],
  }
  const baselines = {}
  const metrics = []
  async function check(name, cycle) {
    assert.equal(await page.locator('.render canvas').count(), 1)
    assert.deepEqual(
      (await page.locator('.tree-row .node').allTextContents()).map((name) => name.trim()),
      expectedNames[name],
    )
    const footer = page.locator('footer')
    assert.match(await footer.innerText(), /已载入 3 \/ 3/)
    const current = {
      name,
      cycle,
      geometries: Number(await footer.getAttribute('data-geometries')),
      textures: Number(await footer.getAttribute('data-textures')),
      modelRequests,
    }
    baselines[name] ??= { geometries: current.geometries, textures: current.textures }
    assert.deepEqual(
      { geometries: current.geometries, textures: current.textures },
      baselines[name],
      name + ' 资源必须回到首次基线',
    )
    metrics.push(current)
    assert.equal(telemetryRequests.length, 0, '普通场景切换不得创建遥测流')
    assert.equal(f.streams.size, 0)
    assert.equal(f.getTelemetryRequests(), 0)
  }
  await check('循环水泵站', -1)
  for (let cycle = 0; cycle < 20; cycle++) {
    await switchScene(page, '小型机房')
    await check('小型机房', cycle)
    await switchScene(page, '循环水泵站')
    await check('循环水泵站', cycle)
  }
  assert.equal(await page.locator('.render canvas').count(), 1)
  assert.equal(modelRequests - metrics[0].modelRequests, 80, '每次三实例场景仅请求两个唯一 GLB')
  assert.equal(metrics.length, 41)
  assert.equal(telemetryRequests.length, 0)
  assert.equal(telemetryClosed.length, 0)
  assert.equal(f.streams.size, 0)
  assert.equal(f.getTelemetryRequests(), 0)
  console.log(
    'AC-22 资源采样',
    JSON.stringify({
      switches: metrics.length - 1,
      baselines,
      first: metrics[0],
      last: metrics.at(-1),
      modelRequests,
      telemetryRequests: telemetryRequests.length,
      telemetryClosed: telemetryClosed.length,
      activeTelemetry: f.streams.size,
    }),
  )
  await shot(page, 'render-lifecycle-20')
})
