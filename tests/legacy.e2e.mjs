import test from 'node:test'
import assert from 'node:assert/strict'
import { preview } from 'vite'
import { browserTest } from './browser.mjs'

for (const fallback of [false, true])
  test(
    'AC-23 ' + (fallback ? '禁用 WebGL 列表及告警' : '机柜选择、开门抽拉、正面详情、U 位与确认'),
    async (t) => {
      const site = await preview({
        root: 'apps/legacy-room',
        preview: { host: '127.0.0.1', port: 4319 },
      })
      t.after(() => site.httpServer.close())
      const page = await (await browserTest(t, fallback ? ['--disable-webgl'] : []))()
      await page.goto('http://127.0.0.1:4319')
      const click = (selector) => page.locator(selector).first().click()
      const content = (selector) => page.locator(selector).first().innerText()
      if (fallback) {
        await page.waitForSelector('.webgl-notice')
        await click('.asset-grid-item:has-text("B-06")')
        assert.match(await content('.asset-identity'), /B-06/)
        await click('.alarm-card:has-text("A-05")')
        assert.match(await content('.asset-identity'), /A-05/)
      } else {
        await page.waitForSelector('canvas')
        await click('.alarm-card')
        assert.match(await content('.asset-identity'), /A-03[\s\S]+39.2/)
        await click('.model-actions button')
        assert.equal(await content('.model-actions button'), '关闭柜门')
        await click('.model-actions button:nth-child(2)')
        assert.equal(await content('.model-actions button:nth-child(2)'), '收回设备')
        await click('.device-inspect:has-text("计算服务器")')
        assert.match(await content('.device-info-panel'), /A-03-SV[\s\S]*接口告警/)
        await click('.rack-2d-device:has-text("存储节点")')
        assert.match(await content('.device-info-panel'), /A-03-ST/)
        await click('.rack-2d-device:has-text("计算服务器")')
        assert.match(await content('.rack-2d-device.selected'), /计算服务器/)
      }
      await click('.acknowledge-button')
      assert.match(await content('.alarm-metric strong'), /^3/)
      assert.match(
        await content(fallback ? '.asset-state' : '.device-detail-state'),
        fallback ? /离线/ : /故障/,
      )
      await page.screenshot({ path: 'evidence/legacy-' + fallback + '.png' })
    },
  )
