import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activePage, compileProject, parseProjectDocument, position, templateIds } from '../packages/project-contract/index.ts'
import { newWork, arrange, moveFrame } from '../apps/studio/work-layout.ts'

const access = { scenes:{ s:'ps' },devices:{ a:'pa', b:'pb' } }

test('layout changes keep bindings, rules and widget identities, snaps use screen distance', () => {
  const work = newWork('s')
  const original = structuredClone(work)
  for (const id of templateIds) {
    const next = arrange(work,id)
    const result = compileProject(next,access)
    assert.deepEqual(result.page.template,{id,version:1})
    assert.deepEqual(result.page.rules,work.page.rules)
    assert.deepEqual(result.page.widgets.map(w=>w.id),work.page.widgets.map(w=>w.id))
  }
  assert.deepEqual(work,original)
  const box = work.page.widgets[1].frame
  assert.equal(position(moveFrame(box,-10,0,[],0.5)).left,0)
  assert.equal(position(moveFrame(box,-9,0,[],0.5)).left,16)
})

test('closed widget capabilities, single viewport and explicit audience apply to template collections', () => {
  const work = newWork('s')
  const metric = work.page.widgets[1]
  delete metric.input
  metric.deviceRefs = ['a','b']
  assert.deepEqual(compileProject(work,access).page.widgets[1].deviceRefs,['pa','pb'])
  const limited = {...access,devices:{a:'pa'}}
  assert.throws(()=>compileProject(work,limited),/授权/)
  for (const invalid of [{deviceRefs:[]},{deviceRef:'b'},{input:'event.device'},{chart:'html'},{title:'<script>'},
    {frame:{...metric.frame,z:-1}},{frame:{...metric.frame,x:1920}}]) {
    const changed = structuredClone(work)
    Object.assign(changed.page.widgets[1],invalid)
    assert.throws(()=>parseProjectDocument(changed))
  }
  work.page.widgets.push({...work.page.widgets[0],id:'other'})
  assert.throws(()=>parseProjectDocument(work),/视口/)
})

test('suspension omits dormant targets, actions and references from public document, then restores them', () => {
  const work = newWork('s')
  work.page.widgets[4].deviceRef = 'a'
  delete work.page.widgets[4].input
  const before = compileProject(work,access)
  work.page.suspended = ['details']
  const result = compileProject(work,{scenes:access.scenes})
  assert.equal(result.modules.includes('details'),false)
  assert.equal(JSON.stringify(result).includes('"pop"'),false)
  assert.equal(result.page.rules.some(r=>r.on==='room.doubleTap'),false)
  work.page.suspended = []
  assert.deepEqual(compileProject(work,access),before)
  work.page.rules[1].disabled = true
  assert.equal(activePage(work.page).rules.some(r=>r.on==='room.doubleTap'),false)
})
