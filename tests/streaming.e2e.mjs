import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../apps/server/index.mjs'
import { startStreamFixture } from '../apps/test-api/stream-fixture.mjs'
import { browserTest } from './browser.mjs'

const press = (page, name) => page.getByRole('button', { name, exact: true }).click()
const fill = (page, name, value) => page.getByLabel(name, { exact: true }).fill(String(value))
async function waitFor(check, timeout = 5000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await check()) return
    await delay(25)
  }
  throw Error('等待条件超时')
}

test('P1-02 Owner 通过 UI 登记 SSE、保存密文并完成真实映射', { timeout: 60000 }, async (t) => {
  const fixture = await startStreamFixture({ secret: randomUUID() })
  const dir = mkdtempSync(join(tmpdir(), 'studio-stream-ui-'))
  const owner = randomUUID()
  const app = await createApp({
    OWNER_KEY: owner,
    STORAGE: dir,
    SOURCE_MASTER_KEY: randomBytes(32).toString('base64'),
    REST_ALLOWLIST: JSON.stringify([{ endpoint: fixture.sse, mode: 'collection', protocol: 'sse', addresses: ['127.0.0.1'] }]),
  })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const base = `http://127.0.0.1:${app.server.address().port}`
  const newPage = await browserTest(t)
  t.after(async () => {
    await fixture.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const page = await newPage()
  page.setDefaultTimeout(8000)
  const leaks = []
  page.on('request', (request) => {
    if (request.url().startsWith(fixture.sse) || request.url().includes(fixture.secret)) leaks.push(request.url())
  })
  await page.goto(base)
  await page.locator('[type=password]').fill(owner)
  await press(page, '进入工作区')
  await waitFor(() => page.getByLabel('导入模型').isEnabled())
  await page.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  try {
    await page.locator('article').filter({ hasText: '2048' }).waitFor()
  } catch (error) {
    console.log('模型上传阶段页面', await page.locator('body').innerText())
    await page.screenshot({ path: 'evidence/p1-stream-upload-diagnostic.png' })
    throw error
  }
  await press(page, '加入场景')
  await press(page, '绑定设备')
  await press(page, '管理数据源')
  const dialog = page.getByRole('dialog', { name: '数据源', exact: true })
  const protocol = dialog.getByRole('combobox', { name: '协议' })
  await protocol.fill('SSE')
  await dialog.getByRole('option', { name: '上游 SSE' }).waitFor()
  await protocol.press('Enter')
  assert.equal(await protocol.inputValue(), '上游 SSE')
  await fill(dialog, '名称', '本机 SSE')
  await fill(dialog, '已批准资源', fixture.sse)
  await dialog.getByRole('checkbox').check()
  await press(dialog, '登记来源')
  await dialog.getByRole('combobox', { name: '已登记来源' }).click()
  await dialog.getByRole('option', { name: /本机 SSE/ }).click()
  await fill(dialog, '上游凭据', fixture.secret)
  await press(dialog, '更新凭据')
  assert.equal(await dialog.getByLabel('上游凭据', { exact: true }).inputValue(), '')
  await page.screenshot({ path: 'evidence/p1-stream-source-config.png' })
  await press(dialog, '关闭')

  await press(page, '绑定设备')
  await page.getByRole('heading', { name: '实时数据绑定', exact: true }).waitFor()
  await fill(page, '外部设备 ID', 'A')
  await fill(page, '读数字段路径', '/metrics/temperature')
  await fill(page, '字段标签', '温度')
  await fill(page, '单位', '°C')
  await fill(page, '越限 ≥', 35)
  await press(page, '测试映射')
  await waitFor(() => fixture.counters.sseClients === 1)
  fixture.sendSse({ items: [{ id: 'A', metrics: { temperature: 26.4 }, time: new Date().toISOString() }] })
  await page.locator('output').filter({ hasText: '26.4' }).waitFor()
  await page.locator('output').filter({ hasText: '实时' }).waitFor()
  await page.setViewportSize({ width: 1366, height: 1000 })
  await page.locator('output').scrollIntoViewIfNeeded()
  await page.screenshot({ path: 'evidence/p1-stream-mapping.png' })
  const workspace = await (await page.request.get(base + '/api/manage/workspace')).json()
  assert.equal(workspace.sources[0].protocol, 'sse')
  assert.equal(workspace.sources[0].hasSecret, 1)
  assert.ok(!JSON.stringify(workspace).includes(fixture.secret))
  assert.deepEqual(leaks, [])
  console.log('P1-02 UI：SSE 登记、密文更新、真实 26.4 映射通过；浏览器直连上游/密钥 URL 为 0')
})
