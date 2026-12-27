import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { browserTest } from './browser.mjs'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'

process.env.CHROME_BIN ||= '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const f02Evidence = process.env.G0_F02_EVIDENCE_DIR || 'evidence'
mkdirSync(f02Evidence, { recursive: true })
const f02Shot = (page, name) => page.screenshot({ path: join(f02Evidence, 'g0-f02-' + name + '.png') })

async function fixture(t, settings = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-conflict-'))
  const owner = randomUUID()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir, ...settings })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const newPage = await browserTest(t)
  async function login(prepare) {
    const page = await newPage()
    if (prepare) await prepare(page)
    page.setDefaultTimeout(10000)
    await page.goto(base)
    await page.locator('[type=password]').fill(owner)
    await button(page, '进入工作区').click()
    await page.waitForSelector('main')
    return page
  }
  const workspace = async (page, sceneId = '') => {
    const response = await page.request.get(
      base + '/api/manage/workspace' + (sceneId ? '?scene=' + encodeURIComponent(sceneId) : ''),
    )
    assert.equal(response.status(), 200)
    return response.json()
  }
  return { base, newPage, login, workspace }
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
async function fill(page, name, value) {
  await page.getByLabel(name, { exact: true }).fill(String(value))
  await page.keyboard.press('Tab')
}
async function nameScene(page, title, name, confirmation = '') {
  const dialog = page.getByRole('dialog', { name: title, exact: true })
  await dialog.getByLabel('场景名称', { exact: true }).fill(name)
  await button(dialog, '确定').click()
  if (confirmation)
    await button(page.getByRole('dialog', { name: '切换场景？', exact: true }), confirmation).click()
}
async function save(page, status = 200) {
  const response = page.waitForResponse(
    (item) => item.url().endsWith('/api/manage/draft') && item.request().method() === 'PUT',
  )
  await button(page, '保存').click()
  const result = await response
  assert.equal(result.status(), status)
  return result
}
async function readLocalDraft(page, sceneId) {
  return page.evaluate(
    (id) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('scene-studio', 1)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const get = db.transaction('drafts', 'readonly').objectStore('drafts').get(id)
          get.onsuccess = () => {
            resolve(get.result)
            db.close()
          }
          get.onerror = () => {
            reject(get.error)
            db.close()
          }
        }
      }),
    sceneId,
  )
}
async function eventually(read, accept, timeout = 6000) {
  const deadline = Date.now() + timeout
  let value
  do {
    value = await read()
    if (accept(value)) return value
    await delay(100)
  } while (Date.now() < deadline)
  return value
}

test('AC-08 登录前的 online 事件不会触发空文档保存', async (t) => {
  const { base, newPage } = await fixture(t)
  const page = await newPage()
  await page.goto(base)
  await page.locator('[type=password]').waitFor()
  await page.context().setOffline(true)
  await page.context().setOffline(false)
  await delay(500)
  assert.deepEqual(await page.locator('[role=alert]').allTextContents(), [])
  assert.equal(await page.locator('[type=password]').count(), 1)
})

test('AC-06/08 离线草稿保留并在 online 后自动保存、确认后清理', { timeout: 30000 }, async (t) => {
  const { login, workspace } = await fixture(t)
  const page = await login()
  const sceneId = (await workspace(page)).draft.sceneId
  await page.context().setOffline(true)
  await fill(page, '场景名', '离线后自动恢复')
  await page.getByText('离线草稿', { exact: true }).waitFor({ timeout: 5000 })
  assert.equal((await readLocalDraft(page, sceneId)).name, '离线后自动恢复')
  assert.equal((await workspace(page)).draft.name, '我的场景')
  await page.context().setOffline(false)
  const recovered = await eventually(
    () => workspace(page),
    (value) => value.draft.name === '离线后自动恢复',
  )
  assert.equal(recovered.draft.name, '离线后自动恢复', 'online 后无需手动保存')
  // The workspace GET can observe the SQLite write before the browser commits its IndexedDB cleanup.
  await page.locator('header').filter({ hasText: '已保存 · r' }).waitFor()
  assert.equal(await readLocalDraft(page, sceneId), undefined, '服务器确认后才清理本地草稿')
})

test('AC-06 未完成设备绑定的草稿会自动保存', { timeout: 30000 }, async (t) => {
  const upstream = await startTest()
  t.after(() => upstream.server.close())
  const { login, workspace } = await fixture(t, {
    TEST_ENDPOINT: upstream.url + '/devices',
    TEST_KEY: randomUUID(),
  })
  const page = await login()
  await page.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  await page.getByTitle('加入场景 · vessel.glb').click()
  await button(page, '数据绑定').click()
  await button(page, '绑定设备').click()
  await fill(page, '外部设备 ID', '')
  await fill(page, '读数字段路径', '')
  assert.equal(await page.getByLabel('外部设备 ID').inputValue(), '')
  assert.equal(await page.getByLabel('读数字段路径').inputValue(), '')
  const result = await eventually(
    () => workspace(page),
    (value) => value.draft.bindings.length === 1,
  )
  assert.equal(result.draft.bindings.length, 1, '待配置绑定也应写入服务器草稿')
  assert.equal(result.draft.bindings[0].externalDeviceId, '')
  assert.equal(result.draft.bindings[0].fieldPath, '')
  assert.equal(result.draft.nodes.length, 1)
})

test('AC-09 连续 20 次编辑、撤销和重做恢复同一份 Scene JSON', { timeout: 60000 }, async (t) => {
  const { login, workspace } = await fixture(t)
  const page = await login()
  await page.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  await page.getByTitle('加入场景 · vessel.glb').click()
  for (let i = 0; i < 20; i++) await fill(page, '位置 · mX', i + 1)
  await save(page)
  const expected = (await workspace(page)).draft
  await page.locator('header strong').click()
  for (let i = 0; i < 20; i++) await page.keyboard.press('Control+z')
  assert.equal(await page.getByLabel('位置 · mX').inputValue(), '0')
  assert.equal(new Set((await readLocalDraft(page, expected.sceneId)).nodes.map((node) => node.id)).size, 1)
  for (let i = 0; i < 20; i++) await page.keyboard.press('Control+y')
  assert.equal(await page.getByLabel('位置 · mX').inputValue(), '20')
  assert.ok(await button(page, '重做 Ctrl Y').isDisabled())
  await save(page)
  const actual = (await workspace(page)).draft
  assert.deepEqual({ ...actual, revision: 0 }, { ...expected, revision: 0 })
  assert.equal(new Set(actual.nodes.map((node) => node.id)).size, actual.nodes.length)
  assert.equal(new Set(actual.bindings.map((binding) => binding.id)).size, actual.bindings.length)
})

test('AC-08 两个独立浏览器上下文产生 409，可比较并保留冲突副本', { timeout: 40000 }, async (t) => {
  const { base, login, workspace } = await fixture(t)
  const first = await login()
  const second = await login()
  assert.notEqual(first.context(), second.context(), '两个页面必须使用独立浏览器上下文')
  const stale = (await workspace(second)).draft
  const traffic = []
  second.on('request', (request) => {
    if (request.url().includes('/api/manage/')) traffic.push('> ' + request.method() + ' ' + new URL(request.url()).pathname)
  })
  second.on('requestfinished', (request) => {
    if (request.url().includes('/api/manage/')) traffic.push('< ' + request.method() + ' ' + new URL(request.url()).pathname)
  })
  second.on('requestfailed', (request) => {
    if (request.url().includes('/api/manage/')) traffic.push('! ' + request.method() + ' ' + new URL(request.url()).pathname)
  })
  await fill(first, '场景名', '浏览器 A')
  await save(first)
  await fill(second, '场景名', '浏览器 B')
  let attempts = 0
  second.on('request', (request) => {
    if (request.url().endsWith('/api/manage/draft') && request.method() === 'PUT') attempts++
  })
  await save(second, 409)
  const conflictAttempts = attempts
  await second.getByText('版本冲突', { exact: true }).waitFor()
  await delay(3200)
  assert.equal(attempts, conflictAttempts, '409 不得自动重试或覆盖')
  await button(second, '比较服务器版本').click()
  await second.getByText(/服务器 浏览器 A · r1/).waitFor()
  const beforeCopy = await workspace(second, stale.sceneId)
  assert.equal(beforeCopy.draft.name, '浏览器 A')
  assert.equal(beforeCopy.scenes.length, 1, '确认副本前不得产生半写入场景')
  await f02Shot(second, 'compare')
  try {
    const created = second.waitForResponse(
      (response) => response.url().endsWith('/api/manage/scenes') && response.request().method() === 'POST',
    )
    await button(second, '保留为新副本').click()
    await nameScene(second, '副本名称', '浏览器 B')
    const createdResponse = await created
    assert.equal(createdResponse.status(), 200)
    const copy = await createdResponse.json()
    assert.notEqual(copy.sceneId, stale.sceneId)
    assert.equal(copy.revision, 0)
    assert.equal(copy.name, '浏览器 B')
    assert.equal(attempts, conflictAttempts, '创建冲突副本不得再次使用旧 revision 保存')
    await second.waitForFunction((id) => localStorage.getItem('studio:last') === id, copy.sceneId)
    const copiedWorkspace = await workspace(second, copy.sceneId)
    assert.equal(copiedWorkspace.draft.name, '浏览器 B')
    assert.equal(copiedWorkspace.scenes.length, 2, '只能新增一份副本')
    assert.equal((await workspace(first, stale.sceneId)).draft.name, '浏览器 A', '原服务器版本不被覆盖')
    const denied = await fetch(base + '/api/manage/scenes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio': '1' },
      body: JSON.stringify({ name: '不应创建' }),
    })
    assert.equal(denied.status, 403, '无管理会话不得创建副本')
    assert.equal((await workspace(second)).scenes.length, 2, '越权请求不得产生半写入场景')
    console.log('G0/F02 管理请求序列', traffic)
    await f02Shot(second, 'copy-created')
  } catch (error) {
    console.log('G0/F02 失败时管理请求序列', traffic)
    await f02Shot(second, 'failure')
    throw error
  }
})

test('AC-09 保存中撤销后仍协调 revision 并保存当前内容', { timeout: 30000 }, async (t) => {
  const { login, workspace } = await fixture(t)
  const page = await login()
  const sceneId = (await workspace(page)).draft.sceneId
  await fill(page, '场景名', 'S')
  await save(page)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  t.after(() => release.resolve())
  let delayed = false
  await page.route('**/api/manage/draft', async (route) => {
    if (!delayed) {
      delayed = true
      entered.resolve()
      await release.promise
    }
    await route.continue()
  })
  await fill(page, '场景名', 'A')
  await button(page, '保存').click()
  await entered.promise
  await page.locator('header strong').click()
  await page.keyboard.press('Control+z')
  assert.equal(await page.getByLabel('场景名', { exact: true }).inputValue(), 'S')
  release.resolve()
  const result = await eventually(
    () => workspace(page),
    (value) => value.draft.name === 'S' && value.draft.revision === 3,
    8000,
  )
  assert.equal(result.draft.name, 'S', 'A 确认后必须再次保存撤销后的 S')
  assert.equal(result.draft.revision, 3, 'S r1 → A r2 → S r3')
  const local = await eventually(() => readLocalDraft(page, sceneId), (value) => value === undefined)
  assert.equal(local, undefined, '最终服务器确认 S 后不得残留未确认草稿')
})

test('AC-08 撤销使延迟失败过期，不覆盖状态或重建重试', { timeout: 30000 }, async (t) => {
  const { login, workspace } = await fixture(t)
  const page = await login()
  await fill(page, '场景名', 'S')
  await save(page)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  t.after(() => release.resolve())
  let attempts = 0
  await page.route('**/api/manage/draft', async (route) => {
    attempts++
    entered.resolve()
    await release.promise
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '失败' }) })
  })
  await fill(page, '场景名', 'A')
  await button(page, '保存').click()
  await entered.promise
  await page.locator('header strong').click()
  await page.keyboard.press('Control+z')
  release.resolve()
  await delay(1800)
  assert.equal(attempts, 1, '已撤销请求的失败不得触发新保存')
  await page.getByText(/已保存 · r1/).waitFor()
  assert.equal((await workspace(page)).draft.name, 'S')
})

test('AC-08 卸载后的延迟失败不得覆盖状态或重试', { timeout: 30000 }, async (t) => {
  const { login } = await fixture(t)
  const page = await login()
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  t.after(() => release.resolve())
  let attempts = 0
  await page.route('**/api/manage/draft', async (route) => {
    attempts++
    entered.resolve()
    await release.promise
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '失败' }) })
  })
  await fill(page, '场景名', '卸载前编辑')
  await button(page, '保存').click()
  await entered.promise
  await page.evaluate(() => document.querySelector('#app').__vue_app__.unmount())
  assert.equal(await page.locator('#app').innerText(), '')
  release.resolve()
  await delay(1800)
  assert.equal(attempts, 1, '卸载后的响应不得重建自动重试')
  assert.equal(await page.locator('#app').innerText(), '')
})

test('AC-08 持续失败按 1.5 秒起步指数退避并以 30 秒封顶', { timeout: 30000 }, async (t) => {
  const { login } = await fixture(t)
  const page = await login(async (p) => p.clock.install())
  await page.clock.pauseAt(Date.now() + 1000)
  let attempts = 0
  await page.route('**/api/manage/draft', async (route) => {
    attempts++
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '失败' }) })
  })
  await fill(page, '场景名', '持续失败')
  const delays = [1500, 1500, 3000, 6000, 12000, 24000, 30000, 30000]
  for (const [index, wait] of delays.entries()) {
    await page.clock.runFor(wait - 1)
    assert.equal(attempts, index, `第 ${index + 1} 次请求不得提前`)
    await page.clock.runFor(1)
    const count = await eventually(() => attempts, (value) => value === index + 1, 2000)
    assert.equal(count, index + 1)
    await page.getByText('保存失败', { exact: true }).waitFor()
  }
})

test('AC-06/08 两个场景往返恢复各自草稿与选中节点', { timeout: 40000 }, async (t) => {
  const { login } = await fixture(t)
  const page = await login(async (p) => p.clock.install())
  await page.clock.pauseAt(Date.now() + 1000)
  await fill(page, '场景名', '场景 A')
  await page.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  await page.getByTitle('加入场景 · vessel.glb').click()
  await fill(page, '实例名称', 'A 一')
  await page.getByTitle('加入场景 · vessel.glb').click()
  await fill(page, '实例名称', 'A 二')
  await save(page)
  await fill(page, '实例名称', 'A 草稿二')
  const created = page.waitForResponse(
    (response) => response.url().endsWith('/api/manage/scenes') && response.request().method() === 'POST',
  )
  await page.getByTitle('场景管理').click()
  await button(page, '新场景').click()
  await nameScene(page, '新场景名称', '场景 B', '继续新建')
  await (await created).json()
  await page.waitForFunction(() => document.querySelector('.title')?.value === '场景 B')
  for (const name of ['B 一', 'B 二']) {
    await page.getByTitle('加入场景 · vessel.glb').click()
    await fill(page, '实例名称', name)
  }
  await save(page)
  await fill(page, '实例名称', 'B 草稿二')
  async function switchScene(name) {
    await page.getByTitle('场景管理').click()
    const response = page.waitForResponse(
      (item) => item.url().includes('/api/manage/workspace?scene=') && item.request().method() === 'GET',
    )
    await button(page, name).click()
    const confirmation = page.getByRole('dialog', { name: '切换场景？', exact: true })
    if (await confirmation.isVisible()) await button(confirmation, '继续切换').click()
    await response
    await page.waitForFunction((value) => document.querySelector('.title')?.value === value, name)
  }
  async function restore(scene, name) {
    assert.equal(await page.locator('.node[aria-pressed=true]').innerText(), name.replace('草稿', ''))
    await button(page, '恢复草稿').click()
    assert.equal(await page.getByLabel('实例名称').inputValue(), name)
    assert.equal(await page.locator('.node[aria-pressed=true]').innerText(), name)
    assert.equal(await page.getByLabel('场景名', { exact: true }).inputValue(), scene)
  }
  await switchScene('场景 A')
  await restore('场景 A', 'A 草稿二')
  await switchScene('场景 B')
  await restore('场景 B', 'B 草稿二')
  await switchScene('场景 A')
  await restore('场景 A', 'A 草稿二')
})

test('AC-06/08 切换与 reload 保留尚未决策的本地草稿', { timeout: 40000 }, async (t) => {
  const { login, workspace } = await fixture(t)
  const page = await login(async (p) => p.clock.install())
  await page.clock.pauseAt(Date.now() + 1000)
  const sceneA = (await workspace(page)).draft
  await fill(page, '场景名', 'A 草稿')
  assert.equal((await eventually(() => readLocalDraft(page, sceneA.sceneId), (value) => value?.name === 'A 草稿'))?.name, 'A 草稿')
  const created = page.waitForResponse(
    (response) => response.url().endsWith('/api/manage/scenes') && response.request().method() === 'POST',
  )
  await page.getByTitle('场景管理').click()
  await button(page, '新场景').click()
  await nameScene(page, '新场景名称', '场景 B', '继续新建')
  const sceneB = await (await created).json()
  await page.waitForFunction(() => document.querySelector('.title')?.value === '场景 B')
  await fill(page, '场景名', 'B 草稿')
  assert.equal((await eventually(() => readLocalDraft(page, sceneB.sceneId), (value) => value?.name === 'B 草稿'))?.name, 'B 草稿')
  async function switchAndNotice(name) {
    await page.getByTitle('场景管理').click()
    const response = page.waitForResponse(
      (item) => item.url().includes('/api/manage/workspace?scene=') && item.request().method() === 'GET',
    )
    await button(page, name).click()
    const confirmation = page.getByRole('dialog', { name: '切换场景？', exact: true })
    if (await confirmation.isVisible()) await button(confirmation, '继续切换').click()
    await response
    await page.waitForFunction((value) => document.querySelector('.title')?.value === value, name)
    await button(page, '恢复草稿').waitFor({ timeout: 4000 })
  }
  await switchAndNotice('我的场景')
  await switchAndNotice('场景 B')
  await page.reload()
  await page.waitForSelector('main')
  await button(page, '恢复草稿').waitFor({ timeout: 4000 })
  await switchAndNotice('我的场景')
  await switchAndNotice('场景 B')
  await button(page, '恢复草稿').click()
  assert.equal(await page.getByLabel('场景名', { exact: true }).inputValue(), 'B 草稿')
})

test('AC-09 服务器已接受但响应悬空时保留撤销后的草稿', { timeout: 30000 }, async (t) => {
  const { login, workspace } = await fixture(t)
  const page = await login()
  const sceneId = (await workspace(page)).draft.sceneId
  await fill(page, '场景名', 'S')
  await save(page)
  const accepted = Promise.withResolvers()
  const release = Promise.withResolvers()
  t.after(() => release.resolve())
  let delayed = false
  await page.route('**/api/manage/draft', async (route) => {
    if (delayed) return route.continue()
    delayed = true
    const response = await route.fetch()
    accepted.resolve(response)
    await release.promise
    await route.fulfill({ response })
  })
  await fill(page, '场景名', 'A')
  await button(page, '保存').click()
  const response = await accepted.promise
  assert.equal(response.status(), 200)
  assert.equal((await workspace(page)).draft.name, 'A', '服务器已接受 A r2')
  await page.locator('header strong').click()
  await page.keyboard.press('Control+z')
  const pending = await eventually(() => readLocalDraft(page, sceneId), (value) => value?.name === 'S', 2500)
  assert.equal(pending?.name, 'S', '响应释放前必须保留撤销后的 S 草稿')
  release.resolve()
  const result = await eventually(
    () => workspace(page),
    (value) => value.draft.name === 'S' && value.draft.revision === 3,
    8000,
  )
  assert.equal(result.draft.revision, 3)
  const local = await eventually(() => readLocalDraft(page, sceneId), (value) => value === undefined)
  assert.equal(local, undefined)
})

test('AC-06/08 延迟恢复读取不得清除载入期间的新编辑', { timeout: 40000 }, async (t) => {
  const { login, workspace } = await fixture(t)
  const page = await login()
  await fill(page, '场景名', 'S')
  await save(page)
  const scene = (await workspace(page)).draft
  await page.evaluate((value) => {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('scene-studio', 1)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const transaction = db.transaction('drafts', 'readwrite')
        transaction.objectStore('drafts').put(value, value.sceneId)
        transaction.oncomplete = () => {
          db.close()
          resolve()
        }
        transaction.onerror = () => {
          db.close()
          reject(transaction.error)
        }
      }
    })
  }, scene)
  assert.equal(JSON.stringify(await readLocalDraft(page, scene.sceneId)), JSON.stringify(scene))
  await page.addInitScript(() => {
    if (sessionStorage.getItem('draft-read-delayed')) return
    sessionStorage.setItem('draft-read-delayed', '1')
    const open = indexedDB.open.bind(indexedDB)
    let delayed = true
    indexedDB.open = (...args) => {
      const request = open(...args)
      if (delayed && args[0] === 'scene-studio') {
        delayed = false
        let handler
        let event
        Object.defineProperty(request, 'onsuccess', {
          configurable: true,
          get: () => handler,
          set: (value) => {
            handler = (event) => {
              window.__readHandlerCalls = (window.__readHandlerCalls ?? 0) + 1
              value.call(request, event)
            }
          },
        })
        request.addEventListener('success', (value) => {
          event = value
          window.__draftReadPending = true
        })
        window.__releaseDraftRead = () => {
          window.__draftReadPending = false
          handler?.call(request, event)
        }
      }
      return request
    }
  })
  await page.route('**/api/manage/draft', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '失败' }) }),
  )
  page.on('dialog', (dialog) => dialog.accept())
  await page.reload()
  await page.waitForSelector('main')
  await page.waitForFunction(() => window.__draftReadPending === true)
  assert.equal(await page.evaluate(() => window.__readHandlerCalls ?? 0), 0)
  await fill(page, '场景名', 'B')
  await fill(page, '场景名', 'S')
  await page.locator('header strong').click()
  await page.keyboard.press('Control+z')
  assert.equal(await page.getByLabel('场景名', { exact: true }).inputValue(), 'B')
  await page.getByText('保存失败', { exact: true }).waitFor({ timeout: 5000 })
  await page.evaluate(() => window.__releaseDraftRead())
  await delay(500)
  const pending = await eventually(() => readLocalDraft(page, scene.sceneId), (value) => value?.name === 'B', 2500)
  assert.equal(pending?.name, 'B', '旧读取结束后必须保留载入期间编辑的 B')
  await page.reload()
  await page.waitForSelector('main')
  await button(page, '恢复草稿').click()
  assert.equal(await page.getByLabel('场景名', { exact: true }).inputValue(), 'B')
})
