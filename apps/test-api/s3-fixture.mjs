import { createServer } from 'node:http'
import { once } from 'node:events'

export async function startS3Fixture() {
  const objects = new Map()
  const requests = []
  const server = createServer(async (req, res) => {
    requests.push(req.url)
    const key = decodeURIComponent(new URL(req.url, 'http://s3.local').pathname.slice(1))
    if (!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256') || req.headers.authorization.includes('undefined')) {
      res.writeHead(403).end()
      return
    }
    if (req.method === 'PUT') {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 16 * 1024 * 1024) {
          res.writeHead(413).end()
          return
        }
        chunks.push(chunk)
      }
      objects.set(key, Buffer.concat(chunks))
      res.writeHead(200, { etag: '"' + objects.size + '"' }).end()
      return
    }
    if (req.method === 'GET' && objects.has(key)) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': objects.get(key).length }).end(objects.get(key))
      return
    }
    if (req.method === 'HEAD' && objects.has(key)) {
      res.writeHead(200, { 'content-length': objects.get(key).length }).end()
      return
    }
    res.writeHead(404, { 'content-type': 'application/xml' }).end('<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code></Error>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    objects,
    requests,
    url: 'http://127.0.0.1:' + server.address().port,
    close() { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) },
  }
}
