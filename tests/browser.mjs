import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
mkdirSync('evidence', { recursive: true })
export async function browserTest(t, args = []) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || 'google-chrome',
    headless: process.env.CHROME_HEADED !== '1',
    args: [
      '--enable-unsafe-swiftshader',
      ...(process.env.CHROME_SWIFTSHADER === '1' ? ['--use-gl=angle', '--use-angle=swiftshader'] : []),
      ...args,
    ],
  })
  const errors = []
  t.after(async () => {
    await browser.close()
    assert.deepEqual(errors, [])
    console.log('Chrome', browser.version(), '未处理异常/意外404', errors.length)
  })
  return async () => {
    const page = await browser.newPage({
      viewport: { width: 1366, height: 768 },
      reducedMotion: 'reduce',
    })
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('response', (r) => {
      if (r.status() === 404) errors.push(new URL(r.url()).pathname)
    })
    return page
  }
}
