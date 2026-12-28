import assert from 'node:assert/strict'
import { errors } from 'playwright-core'

// Chrome may launch a blank tab before it finishes restoring the terminal.
export async function terminalPage(t, context, restartUrl) {
  if (!restartUrl) return context.pages()[0]
  const matches = page => page.url() === restartUrl
  if (!context.pages().some(matches)) {
    try {
      await context.waitForEvent('page', { predicate: matches, timeout: 1000 })
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error
    }
  }
  const pages = context.pages()
  const restored = pages.findLast(matches)
  const page = restored ?? pages[0] ?? await context.newPage()
  await Promise.all(pages.filter(other => other !== page).map(other => other.close()))
  t.diagnostic(`Chrome restart: ${pages.length} startup tabs, ${restored ? 'reused restored terminal' : 'opening terminal'}`)
  return page
}

export function assertRestart(t, context, url, streams) {
  const pages = context.pages()
  const terminals = pages.filter(page => page.url() === url)
  t.diagnostic(`Chrome restart: tabs=${pages.length}, terminal pages=${terminals.length}, active SSE=${streams.size}`)
  assert.equal(pages.length, 1)
  assert.equal(terminals.length, 1)
  assert.equal(streams.size, 1)
}

export async function dumpTerminalPages(t, context) {
  const pages = context.pages()
  t.diagnostic('Chrome context.pages(): ' + pages.length)
  for (const page of pages) {
    const text = await page.locator('body').innerText({ timeout: 1500 }).catch(error => error.message)
    t.diagnostic(page.url() + '\n' + text)
  }
}
