import type { Env } from './env'
import { toBase64Url } from './base64url'
import { isDeviceId, isToken, LIMITS, parseDeviceUpdate } from './validate'

export { Scheduler } from './scheduler'

/**
 * API for the My Subscriptions PWA:
 *   GET    /vapid-public-key       → { publicKey }  (the app's applicationServerKey)
 *   PUT    /devices/:id            → replace this phone's subscription and notification schedule
 *   DELETE /devices/:id            → forget this phone
 * A device proves ownership with `Authorization: Bearer <token>`; the server keeps only its hash.
 */
export default {
  async fetch(request, env): Promise<Response> {
    const origin = request.headers.get('Origin')
    const allowed = env.ALLOWED_ORIGINS.split(',').map((o) => o.trim())
    const cors: Record<string, string> =
      origin && allowed.includes(origin)
        ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
        : {}
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      })

    if (request.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          'Access-Control-Allow-Methods': 'GET, PUT, DELETE',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Max-Age': '86400',
        },
      })

    const { pathname } = new URL(request.url)
    const scheduler = env.SCHEDULER.get(env.SCHEDULER.idFromName('main'))

    if (pathname === '/vapid-public-key' && request.method === 'GET')
      return json(200, { publicKey: await scheduler.publicKey() })

    const match = /^\/devices\/([^/]+)$/.exec(pathname)
    if (!match) return json(404, { error: 'not found' })
    const id = match[1] ?? ''
    const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1] ?? ''
    if (!isDeviceId(id) || !isToken(token)) return json(400, { error: 'device id or token' })
    const tokenHash = toBase64Url(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))),
    )

    if (request.method === 'DELETE') {
      const result = await scheduler.deleteDevice(id, tokenHash)
      return result === 'ok' ? json(200, { ok: true }) : json(403, { error: result })
    }
    if (request.method !== 'PUT') return json(405, { error: 'method not allowed' })

    const raw = await request.text()
    if (raw.length > LIMITS.bodyBytes) return json(413, { error: 'too large' })
    let body: unknown
    try {
      body = JSON.parse(raw)
    } catch {
      return json(400, { error: 'invalid JSON' })
    }
    const now = Date.now()
    const update = parseDeviceUpdate(body, now, env.ALLOW_ANY_PUSH_HOST === '1')
    if (typeof update === 'string') return json(400, { error: update })
    const result = await scheduler.putDevice(id, tokenHash, update, now)
    if (result === 'ok') return json(200, { ok: true, scheduled: update.items.length })
    return json(result === 'full' ? 507 : 403, { error: result })
  },
} satisfies ExportedHandler<Env>
