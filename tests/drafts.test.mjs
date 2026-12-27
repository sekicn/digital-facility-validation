import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clearDraft, readDraft, saveDraft } from '../apps/studio/drafts.ts'

function mockIndexedDB(t, behaviors = []) {
  const original = globalThis.indexedDB
  const storage = new Map()
  const opens = []
  const operations = []
  const uncaught = []
  let calls = 0
  t.after(() => {
    if (original === undefined) delete globalThis.indexedDB
    else globalThis.indexedDB = original
  })

  function emit(target, name) {
    if (name === 'onabort' && target.snapshot) {
      storage.clear()
      for (const [key, value] of target.snapshot) storage.set(key, value)
    }
    try {
      target[name]?.({ target })
    } catch (error) {
      uncaught.push(error)
    }
  }

  globalThis.indexedDB = {
    open(name, version) {
      assert.equal(name, 'scene-studio')
      assert.equal(version, 1)
      const behavior = behaviors[calls++] ?? {}
      if (behavior.openThrow) throw Error('open failed')
      const entry = { behavior, closeCount: 0, abortCount: 0 }
      const request = { error: behavior.openError ?? null }
      const db = {
        createObjectStore() {
          if (behavior.upgradeThrow) throw Error('upgrade failed')
        },
        close() {
          entry.closeCount++
        },
        transaction(name, mode) {
          assert.equal(name, 'drafts')
          if (behavior.transactionThrow) throw Error('transaction failed')
          let aborted = false
          const transaction = {
            snapshot: new Map(storage),
            error: behavior.transactionError ?? Error('transaction event failed'),
            objectStore(store) {
              assert.equal(store, 'drafts')
              if (behavior.objectStoreThrow) throw Error('object store failed')
              const run = (operation, id, value) => {
                operations.push({ operation, id, value, mode })
                if (behavior.runThrow) throw Error('request failed')
                if (operation === 'put') storage.set(id, value)
                if (operation === 'delete') storage.delete(id)
                return { result: operation === 'get' ? storage.get(id) : operation === 'put' ? id : undefined }
              }
              return {
                get: id => run('get', id),
                put: (value, id) => run('put', id, value),
                delete: id => run('delete', id),
              }
            },
            abort() {
              entry.abortCount++
              aborted = true
              queueMicrotask(() => emit(transaction, 'onabort'))
            },
          }
          entry.transaction = transaction
          queueMicrotask(() => {
            if (aborted) return
            if (behavior.transactionEvent === 'error') emit(transaction, 'onerror')
            else if (behavior.transactionEvent === 'abort') emit(transaction, 'onabort')
            else if (behavior.transactionEvent !== 'none') emit(transaction, 'oncomplete')
          })
          return transaction
        },
      }
      request.result = db
      entry.request = request
      opens.push(entry)
      if (behavior.openError) queueMicrotask(() => emit(request, 'onerror'))
      else if (behavior.autoOpen !== false) {
        queueMicrotask(() => emit(request, behavior.upgradeThrow ? 'onupgradeneeded' : 'onsuccess'))
      }
      return request
    },
  }

  return {
    storage,
    opens,
    operations,
    uncaught,
    emitOpen(index, name) {
      emit(opens[index].request, name)
    },
    emitTransaction(index, name) {
      emit(opens[index].transaction, name)
    },
  }
}

async function outcome(promise) {
  return Promise.race([
    promise.then(
      value => ({ status: 'resolved', value }),
      error => ({ status: 'rejected', error }),
    ),
    new Promise(resolve => setTimeout(() => resolve({ status: 'pending' }), 30)),
  ])
}

async function expectRejected(promise) {
  const result = await outcome(promise)
  assert.equal(result.status, 'rejected', '存储操作必须结束，不能保持 pending')
  assert.ok(result.error instanceof Error)
}

async function expectResolved(promise) {
  const result = await outcome(promise)
  assert.equal(result.status, 'resolved', '同场景后续操作必须能继续')
  return result.value
}

test('正常读写删保持串行，并只在事务完成后完成', async t => {
  const mock = mockIndexedDB(t)
  const scene = { sceneId: 'normal', name: '草稿 A' }
  assert.equal(await expectResolved(saveDraft(scene)), scene.sceneId)
  assert.deepEqual(await expectResolved(readDraft(scene.sceneId)), scene)
  assert.equal(await expectResolved(clearDraft(scene.sceneId)), undefined)
  assert.equal(await expectResolved(readDraft(scene.sceneId)), undefined)
  assert.deepEqual(mock.operations.map(item => item.operation), ['put', 'get', 'delete', 'get'])
  assert.deepEqual(mock.opens.map(item => item.closeCount), [1, 1, 1, 1])
  assert.deepEqual(mock.uncaught, [])
})

test('事务 complete 前不提前宣称保存成功', async t => {
  const mock = mockIndexedDB(t, [{ transactionEvent: 'none' }])
  const scene = { sceneId: 'complete-only' }
  const pending = saveDraft(scene)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(await Promise.race([pending.then(() => 'settled', () => 'settled'), Promise.resolve('pending')]), 'pending')
  mock.emitTransaction(0, 'oncomplete')
  assert.equal(await expectResolved(pending), scene.sceneId)
  assert.equal(mock.opens[0].closeCount, 1)
})

test('open 同步抛错和打开请求 error 都 reject，后续读取可继续', async t => {
  mockIndexedDB(t, [{ openThrow: true }, {}, { openError: Error('open denied') }, {}])
  await expectRejected(saveDraft({ sceneId: 'open-throw' }))
  assert.equal(await expectResolved(readDraft('open-throw')), undefined)
  await expectRejected(readDraft('open-error'))
  assert.equal(await expectResolved(readDraft('open-error')), undefined)
})

for (const [name, behavior] of [
  ['transaction 同步抛错', { transactionThrow: true }],
  ['objectStore 同步抛错', { objectStoreThrow: true }],
  ['run 同步抛错', { runThrow: true }],
]) {
  test(`${name} 会 reject、关闭资源且不堵塞同场景后续读取`, async t => {
    const mock = mockIndexedDB(t, [behavior])
    const id = `sync-${name}`
    await expectRejected(saveDraft({ sceneId: id }))
    assert.equal(mock.opens[0].closeCount, 1)
    assert.equal(await expectResolved(readDraft(id)), undefined)
    assert.equal(mock.opens[1].closeCount, 1)
    assert.deepEqual(mock.uncaught, [])
  })
}

test('事务 error 会 reject，后续写入可继续', async t => {
  const mock = mockIndexedDB(t, [{ transactionEvent: 'error' }])
  const id = 'transaction-error'
  await expectRejected(saveDraft({ sceneId: id, name: '旧值' }))
  assert.equal(mock.opens[0].closeCount, 1)
  await expectResolved(saveDraft({ sceneId: id, name: '新值' }))
  assert.equal(mock.storage.get(id).name, '新值')
  assert.deepEqual(mock.uncaught, [])
})

test('事务 abort 与晚到 complete 只关闭一次并 reject', async t => {
  const mock = mockIndexedDB(t, [{ transactionEvent: 'none' }])
  const pending = saveDraft({ sceneId: 'abort' })
  await new Promise(resolve => setTimeout(resolve, 0))
  mock.emitTransaction(0, 'onabort')
  await expectRejected(pending)
  mock.emitTransaction(0, 'oncomplete')
  assert.equal(mock.opens[0].closeCount, 1)
  assert.equal(await expectResolved(readDraft('abort')), undefined)
})

test('blocked 后 reject，晚到 open success 只关闭且不覆盖后续草稿', async t => {
  const mock = mockIndexedDB(t, [{ autoOpen: false }])
  const id = 'blocked'
  const first = saveDraft({ sceneId: id, name: '过时草稿' })
  await new Promise(resolve => setTimeout(resolve, 0))
  mock.emitOpen(0, 'onblocked')
  await expectRejected(first)
  await expectResolved(saveDraft({ sceneId: id, name: '后续草稿' }))
  mock.emitOpen(0, 'onsuccess')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(mock.opens[0].closeCount, 1)
  assert.equal(mock.storage.get(id).name, '后续草稿')
  assert.deepEqual(mock.operations.filter(item => item.operation === 'put').map(item => item.value.name), ['后续草稿'])
  assert.equal(await expectResolved(readDraft(id)), mock.storage.get(id))
  assert.deepEqual(mock.uncaught, [])
})

test('upgrade 同步抛错会 reject，晚到 success 不执行写入', async t => {
  const mock = mockIndexedDB(t, [{ upgradeThrow: true }])
  const id = 'upgrade-error'
  const pending = saveDraft({ sceneId: id, name: '不得写入' })
  await expectRejected(pending)
  mock.emitOpen(0, 'onsuccess')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(mock.opens[0].closeCount, 1)
  assert.equal(mock.storage.has(id), false)
  assert.equal(await expectResolved(readDraft(id)), undefined)
  assert.deepEqual(mock.uncaught, [])
})
