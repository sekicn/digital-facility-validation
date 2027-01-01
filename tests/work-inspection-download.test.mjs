import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectionExportScope } from '../apps/studio/work-inspection-download.ts'

test('directory export uses only public text filter and preserves cross-floor scope', () => {
  const scope = inspectionExportScope({ query: ' 列头柜 A ', device: '' })
  const params = new URLSearchParams(scope)
  assert.deepEqual([...params.keys()], ['query'])
  assert.equal(params.get('query'), '列头柜 A')
  assert.equal(params.has('scene'), false)
  assert.equal(params.has('fields'), false)
})

test('inspection export uses current public device without readings, token or internal ids', () => {
  const params = new URLSearchParams(inspectionExportScope({ query: '二层', device: 'rack-b' }))
  assert.deepEqual([...params.keys()].sort(), ['device', 'query'])
  assert.equal(params.get('device'), 'rack-b')
  assert.equal(params.get('query'), '二层')
  assert.equal(params.has('readings'), false)
  assert.equal(params.has('token'), false)
  assert.equal(params.has('scene'), false)
})

test('blank scope has no query string and never invents a device filter', () => {
  assert.equal(inspectionExportScope({ query: '  ', device: '' }), '')
})
