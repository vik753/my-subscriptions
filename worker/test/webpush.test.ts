import { createECDH, createPublicKey, createVerify } from 'node:crypto'
// Independent reference implementation of RFC 8188 used by the `web-push` npm package.
import ece from 'http_ece'
import { describe, expect, it } from 'vitest'
import { fromBase64Url, toBase64Url } from '../src/base64url'
import { encryptPayload, generateVapidKeys, sendPush, vapidAuthorization } from '../src/webpush'

/** A fake browser: its own P-256 key pair and auth secret, like a real PushSubscription. */
const browser = () => {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = crypto.getRandomValues(new Uint8Array(16))
  return {
    ecdh,
    p256dh: toBase64Url(new Uint8Array(ecdh.getPublicKey())),
    auth: toBase64Url(auth),
    decrypt: (body: Uint8Array) =>
      ece
        .decrypt(Buffer.from(body), {
          version: 'aes128gcm',
          privateKey: ecdh,
          authSecret: Buffer.from(auth).toString('base64url'),
        })
        .toString('utf8'),
  }
}

describe('encryptPayload (RFC 8291)', () => {
  it('produces a body the browser side can decrypt', async () => {
    const ua = browser()
    const message = JSON.stringify({ title: 'Йога', body: 'Початок о 18:00' })
    const body = await encryptPayload(new Uint8Array(Buffer.from(message)), ua)
    expect(ua.decrypt(body)).toBe(message)
  })

  it('writes the aes128gcm header: salt, record size 4096, 65-byte server key', async () => {
    const ua = browser()
    const salt = new Uint8Array(16).fill(7)
    const body = await encryptPayload(new Uint8Array([1, 2, 3]), ua, { salt })
    expect(body.slice(0, 16)).toEqual(salt)
    expect(new DataView(body.buffer).getUint32(16)).toBe(4096)
    expect(body[20]).toBe(65)
    expect(body[21]).toBe(4) // uncompressed point
    // 3 bytes payload + 1 delimiter + 16 bytes GCM tag
    expect(body.length).toBe(21 + 65 + 3 + 1 + 16)
  })

  it('uses a fresh salt and server key for every message', async () => {
    const ua = browser()
    const a = await encryptPayload(new Uint8Array([1]), ua)
    const b = await encryptPayload(new Uint8Array([1]), ua)
    expect(toBase64Url(a)).not.toBe(toBase64Url(b))
  })
})

describe('vapidAuthorization (RFC 8292)', () => {
  it('signs an ES256 JWT for the push service origin that verifies with the public key', async () => {
    const keys = await generateVapidKeys()
    const header = await vapidAuthorization(
      'https://web.push.apple.com/QGuQyavXutnMH/abc',
      keys,
      'https://example.org/app/',
      1_800_000_000,
    )
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header) ?? []
    expect(k).toBe(keys.publicKey)
    const [h, c, s] = (jwt ?? '').split('.') as [string, string, string]
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toEqual({
      aud: 'https://web.push.apple.com',
      exp: 1_800_000_000 + 12 * 3600,
      sub: 'https://example.org/app/',
    })
    const raw = fromBase64Url(keys.publicKey)
    const publicKey = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: toBase64Url(raw.slice(1, 33)),
        y: toBase64Url(raw.slice(33)),
      },
      format: 'jwk',
    })
    const ok = createVerify('SHA256')
      .update(`${h}.${c}`)
      .verify({ key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'))
    expect(ok).toBe(true)
  })

  it('exports a 65-byte uncompressed public key, as PushManager.subscribe expects', async () => {
    const keys = await generateVapidKeys()
    const raw = fromBase64Url(keys.publicKey)
    expect(raw.length).toBe(65)
    expect(raw[0]).toBe(4)
  })
})

describe('sendPush', () => {
  it('posts the encrypted message with Web Push headers', async () => {
    const ua = browser()
    const vapid = await generateVapidKeys()
    let seen: { url: string; init: RequestInit } | null = null
    const fetcher = (async (url: string, init: RequestInit) => {
      seen = { url, init }
      return new Response(null, { status: 201 })
    }) as unknown as typeof fetch
    const res = await sendPush(
      { endpoint: 'https://fcm.googleapis.com/fcm/send/xyz', ...ua },
      { title: 'Yoga' },
      { vapid, subject: 'mailto:a@b.c', nowSeconds: 1, ttl: 600, fetcher },
    )
    expect(res.status).toBe(201)
    const { url, init } = seen as unknown as { url: string; init: RequestInit }
    expect(url).toBe('https://fcm.googleapis.com/fcm/send/xyz')
    const headers = init.headers as Record<string, string>
    expect(headers['Content-Encoding']).toBe('aes128gcm')
    expect(headers.TTL).toBe('600')
    expect(headers.Authorization).toMatch(/^vapid t=.+, k=/)
    expect(ua.decrypt(init.body as Uint8Array)).toBe('{"title":"Yoga"}')
  })
})
