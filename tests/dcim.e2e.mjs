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
  async function put(patch) {
    const response = await fetch(upstream.url + '/__test__/devices/A', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    assert.equal(response.status, 200)
  }
  return { base, newPage, login, put }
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

async function bind(page, externalId = 'A') {
  await button(page, '绑定设备').click()
  if (externalId !== 'A') {
    await page.getByLabel('外部设备 ID', { exact: true }).fill(externalId)
    await page.keyboard.press('Tab')
  }
  await button(page, '测试映射').click()
  await page.locator('output').filter({ hasText: '实时' }).waitFor()
}

async function publish(page) {
  await button(page, '保存').click()
  await page.getByText(/已保存 · r/).waitFor()
  await button(page, '发布只读版').click()
  const link = await page.getByLabel('分享链接').inputValue()
  assert.ok(link.includes('#'))
  await page.locator('.share button').click()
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

test('首项目指引直接创建模板，并为内置测试来源提供可验证的映射默认值', { timeout: 90000 }, async (t) => {
  const { login } = await fixture(t)
  const page = await login()
  await page.getByRole('navigation', { name: '项目交付步骤' }).waitFor()
  await page.getByText('从模板开始，或导入自己的 GLB', { exact: false }).waitFor()
  await page.screenshot({ path: 'evidence/dcim-onboarding.png' })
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
  await button(page, '进入全屏').click()
  await page.locator('.dcim-shell[data-display-mode=immersive], .dcim-shell[data-display-mode=native]').waitFor()
  await page.keyboard.press('Escape')
  await button(page, '退出预览').waitFor()
  await page.locator('.dcim-shell[data-display-mode=window]').waitFor()
  await button(page, '退出预览').click()
})

test('机房与泵站共享专业大屏，1080p 可读、键盘可选、全屏且异常不冒充正常', { timeout: 180000 }, async (t) => {
  const { newPage, login, put } = await fixture(t)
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
    assert.equal(await viewer.locator('.dcim-shell input').count(), 0)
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
    await viewer.locator('.model-tag[data-status=critical]').filter({hasText:'39.5'}).click()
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
    assert.match(await viewer.locator('.reading').innerText(), new RegExp(secondValue))
    await viewer.keyboard.press('ArrowUp')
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
    }
    await viewer.close()
  }
})

async function pageName(page, expected) {
  await page.waitForFunction((name) => document.querySelector('.title')?.value === name, expected)
}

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
    await editor.getByLabel('导入模型').setInputFiles('packages/test-fixtures/'+asset+'.glb')
    await editor.getByTitle('加入场景 · '+asset+'.glb').click()
    await editor.locator('footer').filter({hasText:'已载入 1 / 1'}).waitFor()
    await button(editor,'属性').click()
    const position = editor.getByLabel('位置 · mX',{exact:true})
    await position.fill(String(x))
    await position.press('Tab')
    await button(editor,'数据绑定').click()
    await bind(editor)
    const link = await publish(editor)
    const viewer = await newPage()
    const manifest = viewer.waitForResponse(r=>r.url().endsWith('/manifest'))
    const stream = viewer.waitForResponse(r=>r.url().endsWith('/telemetry'))
    await viewer.goto(link)
    assert.equal((await (await manifest).json()).nodes[0].position[0], x)
    assert.match((await stream).headers()['content-type'], /text\/event-stream/)
    await viewer.locator('.reading').filter({hasText:'24.1'}).waitFor()
    await viewer.locator('footer').filter({hasText:'已载入 1 / 1'}).waitFor()
    await put({temperature})
    await viewer.locator('.critical .reading').filter({hasText:String(temperature)}).waitFor()
    await viewer.locator('.quality[data-quality=live]').waitFor()
    await viewer.screenshot({path:`evidence/upload-${key}.png`})
    await put({temperature:24.1})
    await viewer.locator('.normal .reading').filter({hasText:'24.1'}).waitFor()
    await viewer.close()
  }
})
