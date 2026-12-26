import { createServer } from 'node:http'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', json: 'application/json', wasm: 'application/wasm', glb: 'model/gltf-binary', png: 'image/png', jpg: 'image/jpeg', md: 'text/plain; charset=utf-8' }
export async function startOfflineServer(directory, { host = '127.0.0.1', port = 0 } = {}) {
  const root = resolve(directory)
  const server = createServer(async (req, res) => {
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405).end()
      return
    }
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://offline.local').pathname)
      const name = pathname === '/' ? 'index.html' : pathname.slice(1)
      const path = resolve(root, name)
      if (path !== root && !path.startsWith(root + sep)) {
        res.writeHead(403).end()
        return
      }
      const info = await stat(path)
      if (!info.isFile()) throw Error('not file')
      res.writeHead(200, {
        'content-type': types[path.split('.').pop()] ?? 'application/octet-stream',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'content-security-policy': path.endsWith('basis/ktx2-worker.js')
          ? "default-src 'none'; script-src 'unsafe-eval' 'wasm-unsafe-eval'"
          : "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' blob:; img-src 'self' data: blob:; worker-src 'self' blob:",
      })
      if (req.method === 'HEAD') res.end()
      else createReadStream(path).pipe(res)
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('离线文件不存在')
    }
  })
  server.listen(port, host)
  await once(server, 'listening')
  return {
    url: `http://${host}:${server.address().port}`,
    async close() {
      server.closeAllConnections()
      server.closeIdleConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await startOfflineServer(process.argv[2] || '.', { port: Number(process.env.PORT || 8081) })
  console.log('静态离线查看（非实时）', server.url + '/?offline=1')
}
