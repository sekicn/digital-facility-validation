import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { createApp } from '../apps/server/index.mjs'
import { browserTest } from './browser.mjs'

async function pixels(buffer) {
  return sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true })
}
async function difference(baseline, variant) {
  const [a, b] = await Promise.all([pixels(baseline), pixels(variant)])
  assert.deepEqual(b.info, a.info)
  let total = 0
  for (let index = 0; index < a.data.length; index++) total += Math.abs(a.data[index] - b.data[index])
  return total / a.data.length / 255
}

test('P1-03 三种压缩模型真实解码、视觉对照与解码失败列表降级', { timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-compressed-ui-'))
  const owner = randomUUID()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const base = `http://127.0.0.1:${app.server.address().port}`
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-studio': '1' }, payload: { key: owner } })
  const cookie = login.cookies[0].name + '=' + login.cookies[0].value
  const send = (method, url, payload) => app.inject({ method, url: '/api/manage/' + url, payload, headers: { cookie, 'x-studio': '1', ...(Buffer.isBuffer(payload) ? { 'content-type': 'model/gltf-binary' } : {}) } })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const assets = new Map()
  for (const name of ['vessel.glb', 'vessel-draco.glb', 'vessel-meshopt.glb', 'textured.glb', 'textured-ktx2.glb']) {
    const response = await send('POST', 'assets?name=' + encodeURIComponent(name), readFileSync('packages/test-fixtures/' + name))
    assert.equal(response.statusCode, 200, response.body)
    assets.set(name, response.json().id)
  }
  const newPage = await browserTest(t)
  async function release(name, asset) {
    const scene = (await send('POST', 'scenes', { name })).json()
    scene.nodes = [{ id: randomUUID(), assetVersionId: assets.get(asset), name, bindingId: null, position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1] }]
    const saved = await send('PUT', 'draft', scene)
    assert.equal(saved.statusCode, 200, saved.body)
    const published = await send('POST', 'publish', { scene: scene.sceneId, revision: saved.json().revision })
    assert.equal(published.statusCode, 200, published.body)
    return base + '/?view=' + published.json().id + '#' + published.json().token
  }
  async function capture(link, name) {
    const page = await newPage()
    page.setDefaultTimeout(15000)
    await page.goto(link)
    await page.locator('footer').filter({ hasText: '1 / 1' }).waitFor()
    await page.locator('canvas').first().screenshot({ path: 'evidence/' + name + '.png' })
    const buffer = await page.locator('canvas').first().screenshot()
    await page.close()
    return buffer
  }
  for (const [name, baseline, variant, threshold] of [
    ['draco', 'vessel.glb', 'vessel-draco.glb', 0.035],
    ['meshopt', 'vessel.glb', 'vessel-meshopt.glb', 0.035],
    ['ktx2', 'textured.glb', 'textured-ktx2.glb', 0.08],
  ]) {
    const before = await capture(await release('基线-' + name, baseline), 'p1-' + name + '-baseline')
    const after = await capture(await release('压缩-' + name, variant), 'p1-' + name + '-loaded')
    const error = await difference(before, after)
    assert.ok(error <= threshold, `${name} 像素平均误差 ${error} 超过 ${threshold}`)
    console.log('P1-03 视觉对照', name, 'MAE', error)
  }

  const page = await newPage()
  await page.route('**/draco/*', (route) => route.fulfill({ status: 503, body: 'decoder unavailable' }))
  await page.goto(await release('解码失败', 'vessel-draco.glb'))
  await page.locator('.problem').filter({ hasText: '无法载入' }).waitFor()
  await page.locator('.node').filter({ hasText: '解码失败' }).waitFor()
  await page.locator('footer').filter({ hasText: '0 / 1' }).waitFor()
  await page.screenshot({ path: 'evidence/p1-decoder-fallback.png' })
  console.log('P1-03 Draco 解码 503：明确失败、对象列表保留、未冒充加载成功')
})
