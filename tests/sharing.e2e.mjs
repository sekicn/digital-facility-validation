import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { browserTest } from './browser.mjs'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'

process.env.CHROME_BIN ||= '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function fixture(t) {
  const upstream = await startTest()
  const dir = mkdtempSync(join(tmpdir(), 'studio-sharing-'))
  const owner = randomUUID()
  const editorKey = randomUUID()
  let app
  t.after(async () => {
    if (app) await app.close()
    upstream.server.closeAllConnections()
    await new Promise((resolve) => upstream.server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })
  app = await createApp({
    OWNER_KEY: owner,
    EDITORS: JSON.stringify([{ id: 'editor', key: editorKey }]),
    STORAGE: dir,
    TEST_ENDPOINT: upstream.url + '/devices',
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
  await page.getByTitle('加入场景 · vessel.glb', { exact: true }).click()
  await button(page, '数据绑定').click()
  await button(page, '绑定设备').click()
  await button(page, '测试映射').click()
  await page.locator('.mapping-result[data-quality=live]').waitFor()
  await button(page, '保存').click()
  await page.getByText(/已保存 · r/).waitFor()
  return { base, dir, owner, editorKey, page, newPage }
}
async function publish(page) {
  await button(page, '发布只读版').click()
  const input = page.getByLabel('分享链接', { exact: true })
  await input.waitFor()
  const link = await input.inputValue()
  const releaseId = new URL(link).searchParams.get('view')
  return { link, releaseId, token: link.slice(link.indexOf('#') + 1) }
}
async function closeShare(page) {
  await button(page.locator('.share'), '关闭').click()
}
async function records(page) {
  const details = page.locator('.left-footer details').filter({ hasText: '发布记录' })
  if ((await details.getAttribute('open')) === null) await details.locator('summary').click()
  return details
}
async function revoke(page, id) {
  const list = await records(page)
  const row = list.locator('.row').filter({ hasText: id.slice(0, 8) })
  await button(row, '撤销').click()
  const dialog = page.getByRole('dialog', { name: '撤销此发布？', exact: true })
  const pending = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/manage/releases/' + id) && response.request().method() === 'DELETE',
  )
  await button(dialog, '确认撤销').click()
  assert.equal((await pending).status(), 200)
}
async function denied(page, link) {
  const id = new URL(link).searchParams.get('view')
  const forbidden = page.waitForResponse(
    (response) => response.url().includes('/api/releases/' + id + '/') && response.status() === 403,
  )
  await page.goto(link)
  await forbidden
  await page.getByText('无法打开，请检查网络与分享权限', { exact: true }).waitFor()
  assert.equal(await page.locator('.dcim-shell, .reading').count(), 0)
}
async function firstOpen(page, link, screenshot) {
  await page.goto(link)
  await page.locator('.dcim-detail .reading').filter({ hasText: '24.1' }).waitFor()
  await page.locator('footer').filter({ hasText: '已载入 1 / 1' }).waitFor()
  assert.equal(new URL(page.url()).hash, '')
  await page.screenshot({ path: screenshot })
}

test(
  'PE18 发布后可复制链接，失败时手动选取，合法链接在桌面和手机首次打开',
  { timeout: 90000 },
  async (t) => {
    const { base, page, newPage } = await fixture(t)
    const consoleMessages = []
    page.on('console', (message) => consoleMessages.push(message.text()))
    const { link, releaseId, token } = await publish(page)
    const workspace = await (await page.request.get(base + '/api/manage/workspace')).json()
    const metadata = workspace.releases.find((release) => release.id === releaseId)
    assert.ok(metadata.expires > Date.now())
    assert.match(await page.locator('.share').innerText(), /仅当前只读版本/)
    assert.match(await page.locator('.share').innerText(), /有效期至/)
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base })
    await button(page, '复制链接').click()
    await page.getByText('已复制只读链接', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link)
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error('clipboard denied by test')) },
      })
    })
    await button(page, '复制链接').click()
    await page.getByText('自动复制失败，已选中链接，请手动复制', { exact: true }).waitFor()
    const selection = await page.getByLabel('分享链接', { exact: true }).evaluate((input) => ({
      start: input.selectionStart,
      end: input.selectionEnd,
      focused: input === document.activeElement,
    }))
    assert.deepEqual(selection, { start: 0, end: link.length, focused: true })
    assert.equal(
      await page
        .evaluate(() => Object.values(localStorage).join(''))
        .then((value) => value.includes(token)),
      false,
    )
    assert.equal(
      consoleMessages.some((message) => message.includes(token)),
      false,
    )
    await closeShare(page)
    assert.equal(await page.locator('.share').count(), 0)
    const desktop = await newPage()
    desktop.setDefaultTimeout(12000)
    await desktop.setViewportSize({ width: 1440, height: 900 })
    await firstOpen(desktop, link, 'evidence/pe18-desktop-viewer-1440.png')
    assert.equal((await desktop.request.get(base + '/api/manage/workspace')).status(), 403)
    await desktop.close()
    const mobile = await newPage()
    mobile.setDefaultTimeout(12000)
    await mobile.setViewportSize({ width: 390, height: 844 })
    await firstOpen(mobile, link, 'evidence/pe18-mobile-viewer-390.png')
    assert.equal(await mobile.evaluate(() => document.body.scrollWidth), 390)
    await mobile.close()
    await page.close()
  },
)

test(
  'PE18 发布记录显示真实有效、过期、撤销状态，访问权限不被界面绕过',
  { timeout: 90000 },
  async (t) => {
    const { base, dir, editorKey, page, newPage } = await fixture(t)
    const revoked = await publish(page)
    await closeShare(page)
    await revoke(page, revoked.releaseId)
    const revokedRow = (await records(page))
      .locator('.row')
      .filter({ hasText: revoked.releaseId.slice(0, 8) })
    assert.equal(await revokedRow.locator('.release-state').innerText(), '已撤销')
    assert.match(await revokedRow.innerText(), /链接已失效/)

    const expired = await publish(page)
    await closeShare(page)
    const db = new DatabaseSync(join(dir, 'workspace.sqlite'))
    db.prepare('UPDATE releases SET expires=? WHERE id=?').run(Date.now() - 1000, expired.releaseId)
    db.close()
    await page.reload()
    await page.locator('main').waitFor()
    const expiredRow = (await records(page))
      .locator('.row')
      .filter({ hasText: expired.releaseId.slice(0, 8) })
    assert.equal(await expiredRow.locator('.release-state').innerText(), '已过期')
    assert.match(await expiredRow.innerText(), /已于 .* 失效/)

    const valid = await publish(page)
    await closeShare(page)
    const list = await records(page)
    const validRow = list.locator('.row').filter({ hasText: valid.releaseId.slice(0, 8) })
    assert.equal(await validRow.locator('.release-state').innerText(), '有效')
    assert.match(await validRow.innerText(), /有效期至/)
    assert.match(await validRow.innerText(), /获得链接的人可以查看此只读版本/)
    assert.equal(await list.locator('input').count(), 0)
    for (const release of [revoked, expired, valid])
      assert.equal((await list.innerText()).includes(release.token), false)
    await page.screenshot({ path: 'evidence/pe18-release-management-1440.png' })

    const deniedPage = await newPage()
    deniedPage.setDefaultTimeout(10000)
    await deniedPage.setViewportSize({ width: 390, height: 844 })
    await denied(deniedPage, revoked.link)
    await denied(deniedPage, expired.link)
    await deniedPage.close()
    const visitor = await newPage()
    visitor.setDefaultTimeout(10000)
    await firstOpen(visitor, valid.link, 'evidence/pe18-valid-release-1440.png')
    assert.equal((await visitor.request.get(base + '/api/manage/workspace')).status(), 403)
    await visitor.close()

    const editor = await newPage()
    editor.setDefaultTimeout(10000)
    await editor.setViewportSize({ width: 1440, height: 900 })
    await editor.goto(base)
    await editor.locator('[type=password]').fill(editorKey)
    await button(editor, '进入工作区').click()
    await editor.locator('main').waitFor()
    await editor.locator('.workspace-role').filter({ hasText: 'EDITOR' }).waitFor()
    for (const name of ['发布只读版', '发布设置', '管理数据源'])
      assert.equal(await button(editor, name).count(), 0)
    assert.equal(await editor.locator('.left-footer details').filter({ hasText: '发布记录' }).count(), 0)
    assert.equal(
      (
        await editor.request.post(base + '/api/manage/publish', {
          headers: { 'X-Studio': '1' },
          data: {},
        })
      ).status(),
      403,
    )
    await editor.close()
    await page.close()
  },
)
