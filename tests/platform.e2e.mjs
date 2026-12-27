import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { browserTest } from './browser.mjs'
import { startTest } from '../apps/test-api/index.mjs'
import { setTimeout as delay } from 'node:timers/promises'

const digest = (data) => createHash('sha256').update(data).digest('hex')
const fixture = 'packages/test-fixtures/vessel.glb'
let base
async function allocateBase() {
  const reservation = createServer().listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const { port } = reservation.address()
  await new Promise((resolve) => reservation.close(resolve))
  return 'http://127.0.0.1:' + port
}
const press = (p, name) => p.getByRole('button', { name, exact: true }).click()
const fill = (p, name, value) => p.getByLabel(name, { exact: true }).fill(String(value))
const shot = (p, name) => p.screenshot({ path: 'evidence/' + name + '.png' })
const waitText = (p, selector, text, timeout = 12000) =>
  p.locator(selector).filter({ hasText: text }).first().waitFor({ timeout })

test('真实 GLB → 双实例 → REST 映射 → 重启 → SSE → 发布隔离与撤销', { timeout: 210000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-'))
  const owner = randomUUID(),
    key = randomUUID()
  process.env.TEST_KEY = key
  const { server, url, calls } = await startTest()
  const endpoint = url + '/devices'
  const put = async (patch) => {
    const r = await fetch(url + '/__test__/devices/A', {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + key },
      body: JSON.stringify(patch),
    })
    assert.equal(r.status, 200)
  }
  let proc,
    logs = ''
  async function start() {
    base ??= await allocateBase()
    proc = spawn(process.execPath, ['apps/server/index.mjs'], {
      env: {
        ...process.env,
        OWNER_KEY: owner,
        STORAGE: dir,
        PORT: String(new URL(base).port),
        TEST_ENDPOINT: endpoint,
        POLL_MS: '2000',
      },
    })
    proc.stderr.on('data', (chunk) => (logs += chunk))
    await Promise.race([
      once(proc.stdout, 'data'),
      once(proc, 'exit').then(() => {
        throw Error('server exited')
      }),
    ])
  }
  t.after(() => {
    proc?.kill()
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await start()
  const newPage = await browserTest(t)
  const edit = await newPage()
  edit.setDefaultTimeout(12000)
  const leaks = []
  const monitor = (p) => {
    p.on('request', (r) => {
      if (r.url().includes(key) || r.url().startsWith(url + '/')) leaks.push('请求')
    })
    p.on('response', async (r) => {
      if (!r.headers()['content-type']?.startsWith('application/json')) return
      const body = await r.text().catch(() => '')
      if ([key, endpoint, 'not-for-publishing'].some((s) => body.includes(s))) leaks.push('响应')
    })
  }
  monitor(edit)
  const workspace = async () => (await edit.request.get(base + '/api/manage/workspace')).json()
  const login = async () => {
    await edit.goto(base)
    await edit.locator('[type=password]').fill(owner)
    await press(edit, '进入工作区')
    await edit.waitForSelector('main')
  }
  await login()
  await edit.getByLabel('导入模型').setInputFiles(fixture)
  await waitText(edit, 'article', '2048')
  const options = [
    ['北罐', -1.5, 30, 1.2],
    ['南罐', 1.5, 45, 0.8],
  ]
  for (const [name, x, angle, size] of options) {
    await press(edit, '加入场景')
    await fill(edit, '实例名称', name)
    for (const [k, v] of [
      ['位置 · mX', x],
      ['旋转 · °Y', angle],
      ['缩放Y', size],
    ]) {
      await fill(edit, k, v)
      await edit.keyboard.press('Tab')
    }
  }
  await waitText(edit, 'footer', '2 / 2')
  await edit.locator('.node').first().click()
  await press(edit, '聚焦')
  await press(edit, '记住视角')
  await press(edit, '数据绑定')
  await press(edit, '绑定设备')
  for (const [k, v] of Object.entries({
    '外部设备 ID': 'A',
    集合路径: '/items',
    '设备 ID 路径': '/id',
    '时间路径（可空）': '/time',
    读数字段路径: '/metrics/temperature',
    卡片标题: '北罐监测',
    字段标签: '进水温度',
    单位: '°C',
    '越限 ≥': 35,
  }))
    await fill(edit, k, v)
  await press(edit, '测试映射')
  await waitText(edit, 'output', '24.1')
  await press(edit, '保存')
  await waitText(edit, 'header', '已保存 · r')
  const saved = await workspace()
  const named = await edit.request.post(base + '/api/manage/versions', {
    headers: { 'X-Studio': '1' },
    data: { scene: saved.draft.sceneId, revision: saved.draft.revision, name: '重启前命名版本' },
  })
  assert.equal(named.status(), 200, await named.text())
  const persistentPublish = await edit.request.post(base + '/api/manage/publish', {
    headers: { 'X-Studio': '1' },
    data: { scene: saved.draft.sceneId, revision: saved.draft.revision, days: 1 },
  })
  assert.equal(persistentPublish.status(), 200, await persistentPublish.text())
  const persistent = await persistentPublish.json()
  const before = await workspace()
  assert.ok(before.versions.some((version) => version.name === '重启前命名版本'))
  assert.ok(before.releases.some((release) => release.id === persistent.id))
  const [asset] = before.assets
  assert.equal(asset.hash, digest(readFileSync(fixture)))
  assert.equal(asset.triangles, 2048)
  const { nodes } = before.draft
  assert.notEqual(nodes[0].id, nodes[1].id)
  assert.equal(nodes[1].bindingId, null)
  assert.equal(before.draft.bindings[0].fieldPath, '/metrics/temperature')
  for (const [i, [name, x, angle, size]] of options.entries()) {
    const n = nodes[i]
    assert.equal(n.name, name)
    assert.equal(n.position[0], x)
    assert.ok(Math.abs(n.rotationRadiansXYZ[1] - (angle * Math.PI) / 180) < 1e-6)
    assert.equal(n.scale[1], size)
    assert.equal(n.assetVersionId, asset.id)
  }
  console.log(
    'AC-01/04',
    asset.hash,
    '两实例',
    nodes.map((n) => [n.name, n.position, n.scale, n.rotationRadiansXYZ]),
  )
  await edit.reload()
  await waitText(edit, 'footer', '2 / 2')
  assert.deepEqual(await workspace(), before)
  await shot(edit, 'editor')
  await edit.close()
  proc.kill()
  await once(proc, 'exit')
  await start()
  const editor = await newPage()
  monitor(editor)
  await editor.goto(base)
  await editor.locator('[type=password]').fill(owner)
  await press(editor, '进入工作区')
  await waitText(editor, 'footer', '2 / 2')
  const read = async () => (await editor.request.get(base + '/api/manage/workspace')).json()
  assert.deepEqual(await read(), before)
  assert.equal(
    digest(await (await editor.request.get(base + '/api/manage/assets/' + asset.id)).body()),
    asset.hash,
  )
  assert.equal(digest(readFileSync(join(dir, 'models', asset.hash + '.glb'))), asset.hash)
  const persistentSession = await editor.request.post(base + '/api/releases/' + persistent.id + '/session', {
    headers: { 'X-Studio': '1' },
    data: { token: persistent.token },
  })
  assert.equal(persistentSession.status(), 200, await persistentSession.text())
  const persistentManifest = await editor.request.get(base + '/api/releases/' + persistent.id + '/manifest')
  assert.equal(persistentManifest.status(), 200, await persistentManifest.text())
  const persisted = await persistentManifest.json()
  assert.ok(persisted.sceneVersionId)
  assert.deepEqual(persisted.nodes, before.draft.nodes)
  assert.ok(before.versions.some((version) => version.name === '重启前命名版本'))
  console.log('AC-08 新 Node PID（非容器重启），SQLite 草稿/相机/绑定/资产、命名版本与发布快照回读一致')
  await press(editor, '数据绑定')
  await press(editor, '测试映射')
  await waitText(editor, 'output', '24.1')
  await shot(editor, 'mapping')
  const scheduledFrom = calls.length
  async function publish() {
    await press(editor, '发布只读版')
    const link = await editor.getByLabel('分享链接').inputValue()
    await editor.locator('.share').getByRole('button', { name: '关闭', exact: true }).click()
    return link
  }
  const link = await publish()
  const id = new URL(link).searchParams.get('view')
  const api = base + '/api/releases/' + id
  let streams = 0
  async function viewer() {
    const p = await newPage()
    monitor(p)
    p.on('request', (r) => {
      if (r.url().endsWith('/telemetry')) streams++
    })
    await p.goto(link)
    await waitText(p, '.reading', '24.1')
    await waitText(p, 'footer', '2 / 2')
    assert.equal(new URL(p.url()).hash, '')
    return p
  }
  const a = await viewer(),
    b = await viewer()
  assert.equal(streams, 2)
  const initialCalls = calls.length
  await delay(4300)
  assert.ok(calls.length - initialCalls >= 2 && calls.length - initialCalls <= 3)
  console.log('AC-14 同开两页 SSE', streams, '4.3 秒内上游 GET', calls.length - initialCalls)
  await b.close()
  await waitText(a, '.status', '正常')
  await shot(a, 'normal')
  const started = Date.now()
  await put({ temperature: 41.8 })
  await waitText(a, '.reading', '41.8', 4000)
  await waitText(a, '.status', '越限', 4000)
  const elapsed = Date.now() - started
  console.log('AC-11 24.1 → 41.8，越限延迟 ms', elapsed)
  assert.ok(elapsed <= 4000)
  await shot(a, 'critical')
  await a.locator('.node').last().click()
  await waitText(a, '.quality', '未绑定')
  await a.locator('.node').first().click()
  await waitText(a, '.reading', '41.8')
  assert.equal(await a.locator('input').count(), 0)
  const manifest = async () => (await a.request.get(api + '/manifest')).json()
  const frozen = await manifest()
  assert.ok(!JSON.stringify(frozen).includes('externalDeviceId'))
  assert.ok(!JSON.stringify(frozen).includes('metrics/temperature'))
  assert.equal(
    (
      await a.request.put(base + '/api/manage/draft', {
        headers: { 'X-Studio': '1' },
        data: before.draft,
      })
    ).status(),
    403,
  )
  assert.equal((await a.request.get(api + '/models/' + randomUUID())).status(), 403)
  await press(editor, '属性')
  await fill(editor, '实例名称', '未发布修改')
  await press(editor, '保存')
  await waitText(editor, 'header', '已保存 · r')
  assert.deepEqual(await manifest(), frozen)
  const second = await publish()
  const secondId = new URL(second).searchParams.get('view')
  assert.equal((await a.request.get(base + '/api/releases/' + secondId + '/manifest')).status(), 403)
  const other = await newPage()
  await other.goto(second)
  await waitText(other, '.node', '未发布修改')
  await other.close()
  assert.deepEqual(await manifest(), frozen)
  console.log('AC-15 旧版冻结，新版显示修改；Viewer 写入和跨发布均 403')
  for (const [mode, q, reason] of [
    ['missing-field', 'no_data', '缺少字段'],
    ['invalid-json', 'error', 'JSON'],
    ['limited', 'stale', '429'],
    ['flaky', 'stale', '500'],
    ['slow', 'stale', '请求超时'],
    ['unauthorized', 'unauthorized', '401'],
  ]) {
    await put({ mode })
    await waitText(a, '[data-quality="' + q + '"]', reason)
    assert.equal(await a.locator('.reading').innerText(), '—')
    assert.equal(await a.locator('.status').innerText(), '未知')
    if (mode === 'missing-field') await shot(a, 'missing')
    const previous = calls.length
    const failedAt = calls.at(-1)
    await put({ temperature: 0 })
    await waitText(a, '.reading', /^0/, 38000)
    await waitText(a, '.status', '正常')
    assert.ok(calls.length - previous <= 2)
    console.log(
      'AC-12/13',
      mode,
      q,
      reason,
      '未知、—，恢复为 0，GET 间隔 ms',
      calls[previous] - failedAt,
    )
  }
  const scheduledCalls = calls.slice(scheduledFrom)
  assert.ok(scheduledCalls.slice(1).every((time, i) => time - scheduledCalls[i] >= 1900))
  console.log(
    'AC-14 后台轮询最小间隔 ms',
    Math.min(...scheduledCalls.slice(1).map((time, i) => time - scheduledCalls[i])),
  )
  await editor.getByText('发布记录', { exact: true }).click()
  await editor.locator('.row').filter({ hasText: id.slice(0, 8) }).getByRole('button', { name: '撤销' }).click()
  await editor.getByRole('dialog', { name: '撤销此发布？', exact: true }).getByRole('button', { name: '确认撤销', exact: true }).click()
  await waitText(a, '.welcome', '访问已失效')
  for (const path of ['/manifest', '/models/' + asset.id, '/telemetry']) {
    assert.equal((await a.request.get(api + path, { timeout: 2000 })).status(), 403)
  }
  console.log('AC-18 已开 SSE 断开，manifest/model/telemetry 直接请求 403')
  const dist = 'apps/studio/dist/assets'
  for (const f of readdirSync(dist)) assert.ok(!readFileSync(join(dist, f)).includes(key))
  assert.ok(!logs.includes(key))
  assert.ok(!JSON.stringify(before.draft).includes(key))
  assert.deepEqual(leaks, [])
  console.log('AC-19 bundle、请求 URL、浏览器 JSON、服务 stderr 与草稿抽查通过')
})
