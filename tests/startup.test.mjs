import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadStartup, startupRoute } from '../apps/studio/startup.ts'

test('启动分支保留离线、合法发布、手机和桌面入口的原有优先级', () => {
  assert.equal(startupRoute('?offline=1&view=release-id', true), 'offline')
  assert.equal(startupRoute('?view=release-id', true), 'release')
  assert.equal(startupRoute('?work=work-release-id', true), 'work')
  assert.equal(startupRoute('?view=', true), 'mobile')
  assert.equal(startupRoute('', true), 'mobile')
  assert.equal(startupRoute('', false), 'editor')
})

test('正常动态加载只挂载一次并进入 ready', async () => {
  const component = { name: 'component' }
  let mounts = 0
  let failures = 0
  const status = await loadStartup(
    async () => component,
    (loaded) => {
      assert.equal(loaded, component)
      mounts++
    },
    () => failures++,
  )
  assert.equal(status, 'ready')
  assert.equal(mounts, 1)
  assert.equal(failures, 0)
})

test('分包拒绝只进入一次 failed，不自动重试且不传递敏感错误内容', async () => {
  let loads = 0
  let mounts = 0
  let failureArguments
  const status = await loadStartup(
    async () => {
      loads++
      throw Error('private URL and token must not leave this loader')
    },
    () => mounts++,
    (...args) => { failureArguments = args },
  )
  assert.equal(status, 'failed')
  assert.equal(loads, 1)
  assert.equal(mounts, 0)
  assert.deepEqual(failureArguments, [])
})

test('同步挂载异常也只进入一次 failed', async () => {
  let failures = 0
  const status = await loadStartup(
    async () => ({}),
    () => { throw Error('mount failed') },
    () => failures++,
  )
  assert.equal(status, 'failed')
  assert.equal(failures, 1)
})
