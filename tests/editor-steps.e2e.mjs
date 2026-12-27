import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { browserTest } from './browser.mjs'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'

process.env.CHROME_BIN ||= '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function fill(page, label, value) {
  const input = page.getByLabel(label, { exact: true })
  await input.fill(String(value))
  await input.press('Tab')
}
async function choose(page, label, option) {
  await page.getByRole('combobox', { name: label, exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}
async function selectTree(page, name) {
  await page.locator('.tree-row .node').filter({ hasText: name }).first().click()
}
async function testMapping(page, quality = 'live') {
  await button(page, '测试映射').click()
  await page.locator('.mapping-result[data-quality=' + quality + ']').waitFor()
}
async function fixture(t) {
  const upstream = await startTest()
  const dir = mkdtempSync(join(tmpdir(), 'studio-editor-steps-'))
  const owner = randomUUID()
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
    REST_ALLOWLIST: JSON.stringify([
      { endpoint: upstream.url + '/devices/{deviceId}', mode: 'device', addresses: ['127.0.0.1'] },
    ]),
  })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const newPage = await browserTest(t)
  const page = await newPage()
  page.setDefaultTimeout(12000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(base)
  await page.locator('[type=password]').fill(owner)
  await button(page, '进入工作区').click()
  await page.locator('main').waitFor()
  await page.getByLabel('导入模型', { exact: true }).setInputFiles('packages/test-fixtures/vessel.glb')
  await page.getByTitle('加入场景 · vessel.glb', { exact: true }).waitFor()
  for (const [name, x] of [
    ['北罐', -1.5],
    ['南罐', 1.5],
  ]) {
    await page.getByTitle('加入场景 · vessel.glb', { exact: true }).click()
    await fill(page, '实例名称', name)
    await fill(page, '位置 · mX', x)
  }
  await selectTree(page, '北罐')
  await button(page, '数据绑定').click()
  await button(page, '绑定设备').click()
  return { page, upstream }
}
async function assertSteps(page) {
  assert.equal(await page.locator('.binding-step').count(), 3)
  for (const name of ['选择来源与设备', '填写读数与显示', '测试真实映射'])
    await page.getByRole('heading', { name, exact: true }).waitFor()
  const advanced = page.locator('details').filter({ hasText: '高级路径与有效期' })
  assert.equal(await advanced.getAttribute('open'), null)
  assert.equal(await page.getByLabel('有效期（秒）', { exact: true }).isVisible(), false)
}

test(
  'PE17 普通交付人员按三步完成集合绑定，错误纠正和样本最小化保持可见',
  { timeout: 60000 },
  async (t) => {
    const { page } = await fixture(t)
    await assertSteps(page)
    await page.screenshot({ path: 'evidence/pe17-binding-steps-top-1440.png' })
    assert.equal(await page.getByLabel('外部设备 ID', { exact: true }).inputValue(), 'A')
    assert.equal(
      await page.getByLabel('读数字段路径', { exact: true }).inputValue(),
      '/metrics/temperature',
    )
    await fill(page, '字段标签', '进水温度')
    await fill(page, '单位', '°C')
    await testMapping(page)
    assert.match(await page.locator('.mapping-result').innerText(), /24\.1[\s\S]*正常/)
    await fill(page, '读数字段路径', '/metrics/not-found')
    await testMapping(page, 'no_data')
    assert.equal(await page.locator('.mapping-result .reading').count(), 0)
    assert.match(
      await page.locator('.mapping-result').innerText(),
      /缺少字段[\s\S]*\/metrics\/not-found/,
    )
    await fill(page, '读数字段路径', '/metrics/temperature')
    await testMapping(page)
    const sample = await page.locator('.mapping-sample pre').innerText()
    assert.deepEqual(Object.keys(JSON.parse(sample)).sort(), ['/id', '/metrics/temperature', '/time'])
    assert.doesNotMatch(sample, /privateNote|running|dischargePressure|flowRate|tankLevel/)
    await page.screenshot({ path: 'evidence/pe17-binding-steps-1440.png' })
    await page.close()
  },
)

test(
  'PE17 单设备模式和已有高级路径、补充字段、复杂规则均保留且可发现',
  { timeout: 60000 },
  async (t) => {
    const { page, upstream } = await fixture(t)
    await assertSteps(page)
    const advanced = page.locator('details').filter({ hasText: '高级路径与有效期' })
    await advanced.locator('summary').click()
    await fill(page, '时间路径（可空）', '')
    await fill(page, '有效期（秒）', 600)
    const details = page.locator('.right details').filter({ hasText: '详情布局与状态规则' })
    await details.locator('summary').click()
    await fill(page, '说明', '交付复核保留配置')
    await fill(page, '数值小数位', 2)
    await button(page, '添加字段').click()
    const field = page.locator('.right fieldset').filter({ hasText: 'JSON Pointer' }).last()
    await field.getByLabel('显示名', { exact: true }).fill('瞬时流量')
    await field.getByLabel('JSON Pointer', { exact: true }).fill('/metrics/flowRate')
    await field.getByLabel('单位', { exact: true }).fill('m³/h')
    await button(page, '添加优先规则').click()
    const rule = page.locator('.right fieldset').filter({ hasText: '比较值' }).last()
    await rule.getByLabel('比较值', { exact: true }).fill('30')
    await testMapping(page)
    assert.match(await page.locator('.mapping-result').innerText(), /24\.1/)
    await button(page, '保存').click()
    await page.getByText(/已保存 · r/).waitFor()
    await page.reload()
    await page.locator('main').waitFor()
    await selectTree(page, '北罐')
    await button(page, '数据绑定').click()
    const savedAdvanced = page.locator('details').filter({ hasText: '高级路径与有效期' })
    const savedDetails = page.locator('.right details').filter({ hasText: '详情布局与状态规则' })
    assert.match(await savedAdvanced.locator('summary').innerText(), /已配置/)
    assert.match(await savedDetails.locator('summary').innerText(), /已配置/)
    assert.equal(await savedAdvanced.getAttribute('open'), null)
    assert.equal(await savedDetails.getAttribute('open'), null)
    await savedAdvanced.locator('summary').click()
    assert.equal(await page.getByLabel('时间路径（可空）', { exact: true }).inputValue(), '')
    assert.equal(await page.getByLabel('有效期（秒）', { exact: true }).inputValue(), '600')
    await savedDetails.locator('summary').click()
    assert.equal(await page.getByLabel('说明', { exact: true }).inputValue(), '交付复核保留配置')
    assert.equal(await page.getByLabel('数值小数位', { exact: true }).inputValue(), '2')
    const savedField = page.locator('.right fieldset').filter({ hasText: 'JSON Pointer' }).last()
    assert.equal(await savedField.getByLabel('显示名', { exact: true }).inputValue(), '瞬时流量')
    assert.equal(
      await savedField.getByLabel('JSON Pointer', { exact: true }).inputValue(),
      '/metrics/flowRate',
    )
    assert.equal(await savedField.getByLabel('单位', { exact: true }).inputValue(), 'm³/h')
    assert.equal(
      await page
        .locator('.right fieldset')
        .filter({ hasText: '比较值' })
        .last()
        .getByLabel('比较值', { exact: true })
        .inputValue(),
      '30',
    )
    await page.screenshot({ path: 'evidence/pe17-binding-advanced-1440.png' })

    await button(page, '管理数据源').click()
    const sourceDialog = page.getByRole('dialog', { name: '数据源', exact: true })
    await fill(sourceDialog, '名称', '单设备测试 · REST')
    await fill(sourceDialog, '已批准资源', upstream.url + '/devices/{deviceId}')
    await choose(sourceDialog, '模式', '单设备 / MQTT 主题设备')
    const registered = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/manage/sources') && response.request().method() === 'POST',
    )
    await button(sourceDialog, '登记来源').click()
    assert.equal((await registered).status(), 200)
    await page.waitForFunction(() =>
      document
        .querySelector('dialog[open]')
        ?.querySelector('[aria-label="已登记来源"]')
        ?.value.includes('单设备测试'),
    )
    await button(sourceDialog, '关闭').click()
    await selectTree(page, '南罐')
    await button(page, '数据绑定').click()
    await button(page, '绑定设备').click()
    await choose(page, '数据源', '单设备测试 · REST')
    await fill(page, '外部设备 ID', 'B')
    await fill(page, '读数字段路径', '/metrics/temperature')
    await fill(page, '字段标签', '温度')
    await fill(page, '单位', '°C')
    await fill(page, '越限 ≥', 35)
    const singleAdvanced = page.locator('details').filter({ hasText: '高级路径与有效期' })
    await singleAdvanced.locator('summary').click()
    assert.equal(await page.getByLabel('集合路径', { exact: true }).isVisible(), false)
    await testMapping(page)
    assert.match(await page.locator('.mapping-result').innerText(), /25\.1[\s\S]*正常/)
    assert.match(await page.locator('.mapping-identity').innerText(), /设备 ID · B/)
    assert.ok(upstream.calls.length >= 1)
    await page.close()
  },
)
