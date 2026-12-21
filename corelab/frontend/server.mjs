import http from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'

const port = Number(process.env.PORT || 5173)
const adminOrigin = process.env.CORELAB_ADMIN_ORIGIN ? new URL(process.env.CORELAB_ADMIN_ORIGIN) : null
if (adminOrigin && (adminOrigin.protocol !== 'https:' || adminOrigin.href !== adminOrigin.origin + '/'))
  throw new Error('CORELAB_ADMIN_ORIGIN must be an exact HTTPS origin')
const backend = new URL(process.env.API_PROXY_TARGET || 'http://127.0.0.1:8000')
const miniApp = new URL(process.env.MINI_APP_PROXY_TARGET || 'http://127.0.0.1:8001')
const proxySecret = process.env.MINI_APP_PROXY_SECRET
const localHost = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/
const contentTypes = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon', woff2: 'font/woff2', ttf: 'font/ttf',
}
const protections = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
}

function signAddress(address, stamp) {
  return createHmac('sha256', proxySecret).update(`${stamp}:${address}`).digest('hex')
}

function signedAddress(request) {
  const address = request.headers['x-corelab-client-address']
  const stamp = request.headers['x-corelab-client-timestamp']
  const signature = request.headers['x-corelab-client-signature']
  if (typeof address !== 'string' || !isIP(address) || !/^\d{13}$/.test(stamp || '') ||
      Math.abs(Date.now() - Number(stamp)) > 60000 || !/^[a-f0-9]{64}$/.test(signature || '')) return null
  return timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(signAddress(address, stamp), 'hex')) ? address : null
}

function proxy(request, response, target, address, origin, mini) {
  const headers = { ...request.headers }
  for (const name of Object.keys(headers)) {
    if (name.startsWith('x-corelab-client-') || name.startsWith('x-forwarded-') ||
        ['forwarded', 'proxy-authorization', 'cf-connecting-ip'].includes(name)) delete headers[name]
  }
  headers.host = mini ? 'localhost:5173' : target.host
  if (mini) {
    delete headers.cookie
    delete headers.authorization
    if (proxySecret && address && isIP(address)) {
      const stamp = String(Date.now())
      headers['x-corelab-client-address'] = address
      headers['x-corelab-client-timestamp'] = stamp
      headers['x-corelab-client-signature'] = signAddress(address, stamp)
    }
    if (request.headers.origin === origin) headers.origin = 'http://localhost:5173'
  }
  const upstream = http.request(target, { method: request.method, path: request.url, headers }, reply => {
    const outgoing = mini ? reply.headers : { ...reply.headers, ...protections }
    if (origin.startsWith('https://')) outgoing['Strict-Transport-Security'] = 'max-age=31536000'
    response.writeHead(reply.statusCode, outgoing)
    response.flushHeaders()
    reply.pipe(response)
  })
  upstream.on('error', () => {
    if (response.headersSent) response.destroy()
    else response.writeHead(502, { 'Cache-Control': 'no-store' }).end()
  })
  response.once('close', () => {
    if (!response.writableEnded) upstream.destroy()
  })
  request.pipe(upstream)
}

const server = http.createServer(async (request, response) => {
  const host = request.headers.host || ''
  const origin = localHost.test(host) ? `http://${host}` : (host === adminOrigin?.host ? adminOrigin.origin : null)
  if (!origin || !request.url?.startsWith('/') || request.url.startsWith('//'))
    return response.writeHead(421).end()
  let path
  try { path = decodeURIComponent(new URL(request.url, origin).pathname) } catch { return response.writeHead(400).end() }
  if (path === '/mini-app' || path.startsWith('/mini-app/')) {
    const address = (proxySecret && signedAddress(request)) || request.socket.remoteAddress
    return proxy(request, response, miniApp, address, origin, true)
  }
  if (path.startsWith('/api/v1/internal/')) return response.writeHead(404).end()
  if (path === '/api' || path.startsWith('/api/') || path === '/catalog-preview' || path.startsWith('/catalog-preview/'))
    return proxy(request, response, backend, null, origin, false)
  if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(405).end()
  const asset = /^\/assets\/[a-zA-Z0-9_.-]+$/.test(path)
  if (!asset && path.startsWith('/assets/')) return response.writeHead(404).end()
  const filename = asset ? path.slice(1) : 'index.html'
  const file = new URL('./dist/' + filename, import.meta.url)
  const headers = { ...protections,
    'Cache-Control': asset ? 'public, max-age=31536000, immutable' : 'no-store',
    'Content-Type': contentTypes[filename.split('.').at(-1)] || 'application/octet-stream',
  }
  if (origin.startsWith('https://')) headers['Strict-Transport-Security'] = 'max-age=31536000'
  try {
    const metadata = await stat(file)
    if (!metadata.isFile()) return response.writeHead(404).end()
    headers['Content-Length'] = metadata.size
    response.writeHead(200, headers)
    if (request.method === 'HEAD') return response.end()
    const fileStream = createReadStream(file)
    fileStream.on('error', () => response.destroy())
    response.once('close', () => fileStream.destroy())
    fileStream.pipe(response)
  } catch { response.writeHead(404).end() }
})
server.listen(port, '0.0.0.0')
