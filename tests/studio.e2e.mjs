import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { browserTest } from './browser.mjs'
import { createApp } from '../apps/server/index.mjs'

test('空间工坊 · 真模型缩略图、键盘、预览与双尺寸工作区', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'visual-'))
  const key = randomUUID()
  const app = await createApp({ OWNER_KEY: key, STORAGE: dir })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const p = await (await browserTest(t))()
  p.setDefaultTimeout(10000)
  const button = (name) => p.getByRole('button', { name, exact: true })
  const fill = async (name, v) => {
    await p.getByLabel(name, { exact: true }).fill(String(v))
    await p.keyboard.press('Tab')
  }
  const shot = (name) => p.screenshot({ path: 'evidence/' + name + '.png' })
  await p.goto(base)
  await p.locator('[type=password]').fill(key)
  await button('进入工作区').click()
  await p.waitForSelector('main')
  await p.keyboard.press('Tab')
  await shot('empty')
  await fill('场景名', '循环水泵站 / 一期')
  const names = ['循环泵', '稳压罐', '配电柜', '供水管']
  for (const name of names) {
    await p
      .getByLabel('导入模型')
      .setInputFiles('packages/test-fixtures/' + name + '.glb')
    await p.getByTitle('加入场景 · ' + name + '.glb').waitFor()
  }
  await p.waitForFunction(() => document.querySelectorAll('.thumb img').length === 4)
  for (const [model, name, x, z] of [
    [1, '稳压罐 A', -2, -1.4],
    [1, '稳压罐 B', -0.2, -1.4],
    [2, '配电柜', 1.5, -1.4],
    [3, '供水管', 0, 0.1],
    [0, '循环泵 01', -1.5, 1.35],
    [0, '循环泵 02', 1.1, 1.35],
  ]) {
    await p.getByTitle('加入场景 · ' + names[model] + '.glb').click()
    await fill('实例名称', name)
    await fill('位置 · mX', x)
    await fill('位置 · mZ', z)
  }
  await p.getByText(/已载入 6 \/ 6/).waitFor()
  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
  ]) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(400)
    assert.equal(await p.evaluate(() => document.body.scrollWidth), width)
    await shot('studio-' + width)
  }
  const issues = []
  const pump = p.locator('.tree-row').filter({ hasText: '循环泵 02' }).locator('.node')
  await pump.click()
  await button('新建分组').click()
  await p.locator('.tree-row').filter({ hasText: '新分组' }).waitFor()
  await pump.click()
  await button('旋转').click()
  if (await button('旋转').getAttribute('title') !== '旋转 · E') issues.push('旋转工具缺少快捷键提示')
  if (await p.locator('.tools .active-tool-label').filter({ hasText: '旋转' }).count() !== 1) issues.push('当前工具缺少短文字标签')
  await p.evaluate(() => document.activeElement?.blur())
  await p.keyboard.press('w')
  assert.equal(await button('移动').getAttribute('aria-pressed'), 'true')
  await fill('位置 · mX', 1.3)
  await fill('旋转 · °Y', 15)
  await p.evaluate(() => document.activeElement?.blur())
  await p.keyboard.press('Control+z')
  assert.equal(await p.getByLabel('旋转 · °Y', { exact: true }).inputValue(), '0')
  await button('聚焦').click()
  await button('默认视角').click()
  await button('保存').click()
  await p.getByText(/已保存 · r/).waitFor()
  const workspace = await (await p.request.get(base + '/api/manage/workspace')).json()
  const group = workspace.draft.nodes.find(node => node.kind === 'group')
  assert.equal(workspace.draft.nodes.find(node => node.name === '循环泵 02').parentId, group.id)
  const pumpRow = p.locator('.tree-row').filter({ hasText: '循环泵 02' })
  await pumpRow.getByTitle('锁定', { exact: true }).click()
  const copy = p.locator('.right > h2 button').nth(0)
  const remove = p.locator('.right > h2 button').nth(1)
  for (const [name, button] of [['复制', copy], ['移除', remove]]) {
    if (!await button.isDisabled()) issues.push(`锁定后${name}仍可点击`)
    if (await button.getAttribute('title') !== '对象已锁定，请先解锁') issues.push(`锁定后${name}缺少禁用原因`)
  }
  const lockedCount = await p.locator('.node').count()
  await p.keyboard.press('Control+d')
  assert.equal(await p.locator('.node').count(), lockedCount)
  await pumpRow.getByTitle('解锁', { exact: true }).click()
  const beforeCopy = await p.locator('.node').count()
  await p.keyboard.press('Control+d')
  assert.equal(await p.locator('.node').count(), beforeCopy + 1)
  await p.keyboard.press('Control+z')
  assert.equal(await p.locator('.node').count(), beforeCopy)
  await pump.click()
  await pump.click({ modifiers: ['Meta'] })
  assert.equal(await pump.getAttribute('aria-pressed'), 'false')
  await pump.click()
  await p.setViewportSize({ width: 1440, height: 900 })
  await shot('pe-editor-common-1440')
  await p.setViewportSize({ width: 1280, height: 720 })
  assert.equal(await p.evaluate(() => document.body.scrollWidth), 1280)
  const fits = await p.evaluate(() => {
    const tools = document.querySelector('.tools')?.getBoundingClientRect()
    const viewport = document.querySelector('.viewport')?.getBoundingClientRect()
    return tools && viewport && tools.left >= viewport.left && tools.right <= viewport.right
  })
  assert.ok(fits, '工具栏不得超出窄屏画布')
  await shot('pe-editor-common-1280')
  assert.deepEqual(issues, [])
  await button('预览').click()
  await button('退出预览').waitFor()
  await button('退出预览').click()
})
