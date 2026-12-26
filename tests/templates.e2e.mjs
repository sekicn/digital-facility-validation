import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { browserTest } from './browser.mjs'
import { createApp } from '../apps/server/index.mjs'
import { world } from '../packages/scene-engine/tree.ts'
import { texturedZip } from './textured-fixture.mjs'

process.env.CHROME_BIN ||= '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const button = (page, name) => page.getByRole('button', { name, exact: true })
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-templates-'))
  const owner = randomUUID()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const newPage = await browserTest(t)
  async function login() {
    const page = await newPage()
    page.setDefaultTimeout(12000)
    await page.goto(base)
    await page.locator('[type=password]').fill(owner)
    await button(page, '进入工作区').click()
    await page.waitForSelector('main')
    return page
  }
  const workspace = async (page, sceneId = '') => {
    sceneId ||= await page.evaluate(() => localStorage.getItem('studio:last') ?? '')
    const response = await page.request.get(
      base + '/api/manage/workspace' + (sceneId ? '?scene=' + encodeURIComponent(sceneId) : ''),
    )
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  return { app, base, login, workspace, newPage }
}

async function save(page) {
  const pending = page.waitForResponse(
    (response) => response.url().endsWith('/api/manage/draft') && response.request().method() === 'PUT',
  )
  await button(page, '保存').click()
  const response = await pending
  assert.equal(response.status(), 200, await response.text())
  return response.json()
}

async function createTemplate(page, key, name) {
  await page.getByTitle('场景管理').click()
  const pending = page.waitForResponse(
    (response) => response.url().endsWith('/api/manage/templates/' + key) && response.request().method() === 'POST',
  )
  await button(page, key === 'room' ? '使用机房模板' : '使用泵站模板').click()
  assert.equal((await pending).status(), 200)
  await page.waitForFunction((value) => document.querySelector('.title')?.value === value, name)
  await page.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
}

async function fill(page, label, value) {
  await page.getByLabel(label, { exact: true }).fill(String(value))
  await page.keyboard.press('Tab')
}

function near(actual, expected) {
  assert.equal(actual.elements.length, expected.elements.length)
  for (const [index, value] of actual.elements.entries())
    assert.ok(Math.abs(value - expected.elements[index]) < 1e-8, '世界矩阵 epsilon 超出 1e-8')
}

test('AC-02/22 真实创建机房和泵站，共享通用 scene-engine 且无固定场景依赖', { timeout: 90000 }, async (t) => {
  const { login, workspace, newPage } = await fixture(t)
  const page = await login()
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss()
  })
  const scenes = {}
  const prefix = process.env.UI_CAPTURE_PREFIX || 'ui-after'
  for (const [key, name, nodes] of [
    ['room', '小型机房', ['机架 A', '机架 B', '配电柜']],
    ['pump', '循环水泵站', ['循环泵 A', '循环泵 B', '供水管']],
  ]) {
    await createTemplate(page, key, name)
    assert.deepEqual(
      (await page.locator('.tree-row .node').allTextContents()).map((value) => value.trim()),
      nodes,
    )
    scenes[key] = await workspace(page)
    assert.equal(new Set(scenes[key].draft.nodes.map((node) => node.assetVersionId)).size, 2)
    for (const [width, height] of [
      [1280, 720],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height })
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const overflow = await page.evaluate(() => ({
        viewport: [innerWidth, document.documentElement.clientWidth, document.documentElement.scrollWidth],
        body: [document.body.clientWidth, document.body.scrollWidth, document.body.getBoundingClientRect().width],
        wide: [...document.querySelectorAll('body *')].flatMap((element) => {
          const rect = element.getBoundingClientRect()
          const style = getComputedStyle(element)
          return style.display !== 'none' && (element.scrollWidth > element.clientWidth + 1 || rect.right > innerWidth + 1 || rect.left < -1)
            ? [{ tag: element.tagName, class: element.className, client: element.clientWidth, scroll: element.scrollWidth, left: rect.left, right: rect.right, overflow: style.overflow }]
            : []
        }).slice(0, 20),
      }))
      assert.equal(await page.evaluate(() => document.body.scrollWidth), width, JSON.stringify(overflow))
      assert.ok(await page.locator('.viewport').evaluate((element) => element.clientWidth / innerWidth > 0.55))
      assert.ok(await page.locator('aside').evaluateAll((elements) => elements.every((element) => element.scrollWidth <= element.clientWidth)))
      if (key === 'pump' && width === 1280)
        assert.ok(await page.locator('.library').evaluate((element) => element.scrollHeight <= element.clientHeight + 1), '四资产模型库名称完整可见：' + await page.locator('.library').evaluate((element) => JSON.stringify([element.clientHeight, element.scrollHeight])))
      await page.screenshot({ path: `evidence/${prefix}-${key}-editor-${width}.png` })
    }
    await button(page, '发布只读版').click()
    const link = await page.getByLabel('分享链接').inputValue()
    await page.locator('.share button').click()
    const viewer = await newPage()
    await viewer.goto(link)
    await viewer.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
    await viewer.setViewportSize({ width: 1440, height: 900 })
    await viewer.screenshot({ path: `evidence/${prefix}-${key}-release-1440.png` })
    await viewer.close()
  }
  await button(page, '移除实例').click()
  const confirmation = page.getByRole('dialog', { name: '移除实例及相关热点？', exact: true })
  await confirmation.waitFor()
  assert.deepEqual(nativeDialogs, [])
  assert.match(await confirmation.evaluate(() => document.activeElement?.textContent ?? ''), /取消/)
  await page.keyboard.press('Escape')
  await confirmation.waitFor({ state: 'hidden' })
  assert.ok(await button(page, '移除实例').evaluate((element) => element === document.activeElement))
  await button(page, '移除实例').click()
  await confirmation.getByRole('button', { name: '确认移除', exact: true }).click()
  await page.locator('.tree-row .node').nth(2).waitFor({ state: 'detached' })
  assert.equal(await page.locator('.tree-row .node').count(), 2)
  const luminance = await page.locator('header').evaluate((element) => {
    const channels = getComputedStyle(element).backgroundColor.match(/[\d.]+/g).slice(0, 3).map(Number)
    return channels.map((value) => value / 255).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0)
  })
  assert.ok(luminance < 0.2, '编辑器使用低亮度中性色顶栏')
  const roomAssets = new Set(scenes.room.draft.nodes.map((node) => node.assetVersionId))
  assert.equal(scenes.pump.draft.nodes.some((node) => roomAssets.has(node.assetVersionId)), false)
  for (const file of readdirSync('packages/scene-engine', { recursive: true })) {
    if (!file.endsWith('.ts')) continue
    const source = readFileSync(join('packages/scene-engine', file), 'utf8')
    assert.doesNotMatch(source, /Cabinet|Pump|legacy-room|服务器机架|循环泵|配电柜|templates\//)
    for (const match of source.matchAll(/from\s+['"]([^'"]+)['"]/g))
      assert.doesNotMatch(match[1], /test-fixtures|templates|legacy-room/)
  }
  assert.match(readFileSync('apps/studio/Canvas.vue', 'utf8'), /from\s+['"][^'"]*scene-engine['"]/)
  await page.screenshot({ path: 'evidence/templates-pump.png' })
})

test('AC-01/02/04 资产版本上传和场景软删除恢复入口', { timeout: 60000 }, async (t) => {
  const { base, login, workspace } = await fixture(t)
  const page = await login()
  await page.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  const oldArticle = page.locator('article').filter({ hasText: 'vessel.glb' })
  await oldArticle.waitFor()
  await oldArticle.locator('summary').click()
  await oldArticle.getByLabel('上传新版本 · vessel.glb').setInputFiles('packages/test-fixtures/循环泵.glb')
  const newArticle = page.locator('article').filter({ hasText: '循环泵.glb' })
  await newArticle.waitFor()
  assert.match(await oldArticle.innerText(), /版本 v1/)
  await newArticle.locator('summary').click()
  assert.match(await newArticle.innerText(), /版本 v2/)
  await page.getByTitle('加入场景 · vessel.glb').click()
  const original = await save(page)
  assert.equal(original.nodes[0].assetVersionId, (await workspace(page)).assets.find((asset) => asset.version === 1).id)
  await page.getByTitle('场景管理').click()
  await button(page, '新场景').click()
  const naming = page.getByRole('dialog', { name: '新场景名称', exact: true })
  await naming.getByLabel('场景名称', { exact: true }).fill('备用场景')
  await naming.getByRole('button', { name: '确定', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.title')?.value === '备用场景')
  await page.getByTitle('场景管理').click()
  const row = page.locator('dialog .row').filter({ hasText: '我的场景' })
  await row.getByRole('button', { name: '软删除', exact: true }).click()
  await page.getByRole('dialog', { name: '软删除此场景？', exact: true }).getByRole('button', { name: '确认删除', exact: true }).click()
  await row.getByText('已删除', { exact: true }).waitFor()
  assert.equal((await page.request.get(base + '/api/manage/workspace?scene=' + original.sceneId)).status(), 404)
  const restored = page.waitForResponse(
    (response) => response.url().endsWith('/api/manage/scenes/' + original.sceneId + '/restore') && response.request().method() === 'POST',
  )
  await row.getByRole('button', { name: '恢复删除', exact: true }).click()
  assert.equal((await restored).status(), 200)
  assert.equal((await workspace(page, original.sceneId)).draft.sceneId, original.sceneId)
})

test('AC-02/05/07/16 纹理 ZIP 实际渲染，表面热点随父级且分组往返世界矩阵稳定', { timeout: 90000 }, async (t) => {
  const { login, workspace } = await fixture(t)
  const page = await login()
  const canvas = page.locator('.render canvas')
  const blank = await canvas.screenshot()
  const baselineTextures = Number(await page.locator('footer').getAttribute('data-textures'))
  await page.getByLabel('导入模型').setInputFiles({
    name: 'textured.zip',
    mimeType: 'application/zip',
    buffer: texturedZip(),
  })
  const article = page.locator('article').filter({ hasText: 'textured.zip' })
  await article.waitFor()
  await article.locator('summary').click()
  assert.match(await article.innerText(), /1 纹理 · 最大 2 px/)
  await page.getByTitle('加入场景 · textured.zip').click()
  await page.locator('footer').filter({ hasText: '已载入 1 / 1' }).waitFor()
  await page.waitForFunction(
    (baseline) => Number(document.querySelector('footer')?.getAttribute('data-textures')) > baseline,
    baselineTextures,
  )
  const rendered = await canvas.screenshot({ path: 'evidence/templates-textured.png' })
  assert.equal(blank.equals(rendered), false, '纹理模型必须改变真实画布像素')
  const box = await canvas.boundingBox()
  await button(page, '添加热点').click()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.locator('.tree-row .node').filter({ hasText: '新热点' }).waitFor()
  let draft = await save(page)
  const hotspotId = draft.nodes.find((node) => node.kind === 'hotspot').id
  const modelId = draft.nodes.find((node) => node.assetVersionId).id
  const local = draft.nodes.find((node) => node.id === hotspotId).position
  assert.equal(draft.nodes.find((node) => node.id === hotspotId).parentId, modelId)
  await page.locator('.tree-row .node').filter({ hasText: 'textured' }).click()
  await fill(page, '位置 · mX', 3)
  await fill(page, '缩放X', 2)
  await fill(page, '缩放Y', 1.5)
  draft = await save(page)
  assert.deepEqual(draft.nodes.find((node) => node.id === hotspotId).position, local)
  await page.reload()
  await page.waitForSelector('main')
  await page.locator('footer').filter({ hasText: '已载入 2 / 2' }).waitFor()
  draft = (await workspace(page)).draft
  assert.deepEqual(draft.nodes.find((node) => node.id === hotspotId).position, local)
  const beforeGroup = world(draft.nodes.find((node) => node.id === modelId), draft.nodes)
  await page.locator('.tree-row .node').filter({ hasText: 'textured' }).click()
  await button(page, '新建分组').click()
  draft = await save(page)
  near(world(draft.nodes.find((node) => node.id === modelId), draft.nodes), beforeGroup)
  await fill(page, '位置 · mX', 2)
  await fill(page, '缩放X', 2)
  draft = await save(page)
  const beforeUngroup = world(draft.nodes.find((node) => node.id === modelId), draft.nodes)
  await button(page, '移除实例').click()
  await page.getByRole('dialog', { name: '取消分组并保留对象位置？', exact: true }).getByRole('button', { name: '确认移除', exact: true }).click()
  await page.locator('.tree-row .node').filter({ hasText: '新分组' }).waitFor({ state: 'detached' })
  draft = await save(page)
  assert.equal(draft.nodes.some((node) => node.kind === 'group'), false)
  near(world(draft.nodes.find((node) => node.id === modelId), draft.nodes), beforeUngroup)
  assert.deepEqual(draft.nodes.find((node) => node.id === hotspotId).position, local)
})
