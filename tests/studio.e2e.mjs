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
  await button('保存').click()
  await p.getByText(/已保存 · r/).waitFor()
  await p.keyboard.press('Control+d')
  assert.equal(await p.locator('.node').count(), 7)
  await p.keyboard.press('Control+z')
  assert.equal(await p.locator('.node').count(), 6)
  await button('预览').click()
  await button('退出预览').waitFor()
  await button('退出预览').click()
})
