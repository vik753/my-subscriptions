// End-to-end check of the real Worker + Durable Object in workerd (`wrangler dev`):
// a fake push service receives the messages, and a fake browser decrypts them.
// Run: npm run test:e2e
import { spawn } from 'node:child_process'
import { createECDH, createPublicKey, createVerify, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ece from 'http_ece'

const API = 'http://127.0.0.1:8788'
const PUSH_PORT = 8799
const b64u = (buf) => Buffer.from(buf).toString('base64url')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const assert = (cond, msg) => {
  if (!cond) throw new Error(`FAIL: ${msg}`)
  console.log(`ok - ${msg}`)
}

// Fake push service: records requests, answers with `nextStatus`.
const received = []
let nextStatus = 201
const push = createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    received.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) })
    res.statusCode = nextStatus
    res.end()
  })
}).listen(PUSH_PORT, '127.0.0.1')

const persist = mkdtempSync(path.join(tmpdir(), 'push-e2e-'))
const wrangler = spawn(
  'npx',
  [
    'wrangler',
    'dev',
    '--port',
    '8788',
    '--ip',
    '127.0.0.1',
    '--var',
    'ALLOW_ANY_PUSH_HOST:1',
    '--persist-to',
    persist,
    '--log-level',
    'warn',
  ],
  { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, CI: '1' } },
)
const stop = () => {
  wrangler.kill('SIGTERM')
  push.close()
}

try {
  for (let i = 0; ; i++) {
    try {
      await fetch(`${API}/vapid-public-key`)
      break
    } catch {
      if (i > 60) throw new Error('wrangler dev did not start')
      await sleep(500)
    }
  }

  const { publicKey } = await (await fetch(`${API}/vapid-public-key`)).json()
  assert(
    Buffer.from(publicKey, 'base64url').length === 65,
    'VAPID public key is a 65-byte P-256 point',
  )
  const again = await (await fetch(`${API}/vapid-public-key`)).json()
  assert(again.publicKey === publicKey, 'VAPID key is generated once and kept')

  const pre = await fetch(`${API}/devices/x`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://vik753.github.io', 'Access-Control-Request-Method': 'PUT' },
  })
  assert(
    pre.headers.get('access-control-allow-origin') === 'https://vik753.github.io',
    'CORS allows the app origin',
  )
  const foreign = await fetch(`${API}/vapid-public-key`, {
    headers: { Origin: 'https://evil.example.com' },
  })
  assert(foreign.headers.get('access-control-allow-origin') === null, 'CORS ignores other origins')

  // Fake browser subscription.
  const ua = createECDH('prime256v1')
  ua.generateKeys()
  const auth = randomBytes(16)
  const subscription = {
    endpoint: `http://127.0.0.1:${PUSH_PORT}/push/abc`,
    keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) },
  }
  const id = b64u(randomBytes(16))
  const token = b64u(randomBytes(32))
  const now = Date.now()
  const items = [
    { at: now + 2_000, title: 'Yoga', body: 'Starts at 18:00', tag: 'before-1', url: 'hobby/h1' },
    { at: now + 3_000, title: 'Yoga', body: 'Did you go?', tag: 'attend-1', url: '' },
    { at: now + 3_600_000, title: 'Later', body: 'not yet', tag: 'later', url: '' },
  ]
  const put = (devId, tok, body) =>
    fetch(`${API}/devices/${devId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

  const r1 = await put(id, token, { subscription, items })
  assert(r1.status === 200, `PUT schedule → 200 (${r1.status} ${await r1.clone().text()})`)
  assert(
    (await put(id, b64u(randomBytes(32)), { subscription, items })).status === 403,
    'another token cannot overwrite the device',
  )
  assert(
    (await put(id, token, { subscription: { ...subscription, endpoint: 'nope' }, items }))
      .status === 400,
    'invalid body → 400',
  )

  for (let i = 0; received.length < 2 && i < 60; i++) await sleep(500)
  assert(received.length === 2, 'the alarm sent exactly the two due notifications')
  const messages = received.map((r) =>
    JSON.parse(
      ece
        .decrypt(r.body, { version: 'aes128gcm', privateKey: ua, authSecret: b64u(auth) })
        .toString(),
    ),
  )
  assert(
    messages[0].title === 'Yoga' &&
      messages[0].url === 'hobby/h1' &&
      messages[0].tag === 'before-1',
    'first message decrypts with the browser keys, in order',
  )
  assert(messages[1].body === 'Did you go?', 'second message decrypts')
  assert(!('at' in messages[0]), 'the schedule time is not sent to the phone')

  const h = received[0].headers
  assert(
    h['content-encoding'] === 'aes128gcm' && h.ttl && h.urgency === 'high',
    'Web Push headers are set',
  )
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h.authorization)
  assert(k === publicKey, 'VAPID k= is the published key')
  const [jh, jc, js] = jwt.split('.')
  const claims = JSON.parse(Buffer.from(jc, 'base64url'))
  assert(claims.aud === `http://127.0.0.1:${PUSH_PORT}`, 'JWT audience is the push service origin')
  const raw = Buffer.from(publicKey, 'base64url')
  const key = createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33)) },
    format: 'jwk',
  })
  assert(
    createVerify('SHA256')
      .update(`${jh}.${jc}`)
      .verify({ key, dsaEncoding: 'ieee-p1363' }, Buffer.from(js, 'base64url')),
    'JWT signature verifies',
  )

  // Replacing the schedule drops old items; a 410 from the push service forgets the device.
  nextStatus = 410
  const r2 = await put(id, token, {
    subscription,
    items: [{ ...items[0], at: Date.now() + 1_500, tag: 'gone' }],
  })
  assert(r2.status === 200, 'schedule replaced')
  for (let i = 0; received.length < 3 && i < 40; i++) await sleep(500)
  assert(received.length === 3, 'only the new item was sent (the "Later" item was replaced)')
  await sleep(500)
  assert(
    (await put(id, b64u(randomBytes(32)), { subscription, items: [] })).status === 200,
    'after 410 the device was forgotten (a new token may claim the id)',
  )

  const del = await fetch(`${API}/devices/${id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  })
  assert(del.status === 403, 'DELETE with the old token is refused')
  console.log('\nall end-to-end checks passed')
  stop()
  process.exit(0)
} catch (e) {
  console.error(e)
  stop()
  process.exit(1)
}
