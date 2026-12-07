import { concat, fromBase64Url, toBase64Url } from './base64url'

// Web Push without libraries: message encryption (RFC 8291, aes128gcm from RFC 8188) and
// VAPID authentication (RFC 8292), built only on WebCrypto, which Workers provide natively.

const encoder = new TextEncoder()
// Copy into a fresh ArrayBuffer: WebCrypto typings reject views over a possibly shared buffer.
const utf8 = (value: string) => new Uint8Array(encoder.encode(value))

export interface VapidKeys {
  /** Uncompressed P-256 public key (65 bytes), base64url — the app's `applicationServerKey`. */
  publicKey: string
  privateJwk: JsonWebKey
}

export interface PushTarget {
  endpoint: string
  /** Browser's P-256 public key (65 bytes), base64url. */
  p256dh: string
  /** Browser's 16-byte auth secret, base64url. */
  auth: string
}

export const generateVapidKeys = async (): Promise<VapidKeys> => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)
  const privateJwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey
  return { publicKey: toBase64Url(raw), privateJwk }
}

/** `Authorization` header value: a short-lived ES256 JWT for the push service's origin. */
export const vapidAuthorization = async (
  endpoint: string,
  keys: VapidKeys,
  subject: string,
  nowSeconds: number,
): Promise<string> => {
  const encode = (value: object) => toBase64Url(utf8(JSON.stringify(value)))
  const header = encode({ typ: 'JWT', alg: 'ES256' })
  // Push services reject tokens valid longer than 24 h; 12 h leaves room for clock skew.
  const claims = encode({
    aud: new URL(endpoint).origin,
    exp: nowSeconds + 12 * 3600,
    sub: subject,
  })
  const key = await crypto.subtle.importKey(
    'jwk',
    keys.privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  // WebCrypto returns the raw r‖s signature, which is exactly the JWS ES256 format.
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(`${header}.${claims}`)),
  )
  return `vapid t=${header}.${claims}.${toBase64Url(signature)}, k=${keys.publicKey}`
}

const hkdf = async (
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number,
) => {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8),
  )
}

/** Seams for tests: fixed salt and server key pair make the output reproducible. */
export interface EncryptOptions {
  salt?: Uint8Array<ArrayBuffer>
  serverKeys?: CryptoKeyPair
}

/** aes128gcm-encrypted body for one push message (a single record). */
export const encryptPayload = async (
  payload: Uint8Array<ArrayBuffer>,
  target: Pick<PushTarget, 'p256dh' | 'auth'>,
  options: EncryptOptions = {},
): Promise<Uint8Array<ArrayBuffer>> => {
  const uaPublic = fromBase64Url(target.p256dh)
  const authSecret = fromBase64Url(target.auth)
  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16))
  const serverKeys =
    options.serverKeys ??
    ((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
      'deriveBits',
    ])) as CryptoKeyPair)
  const asPublic = new Uint8Array(
    (await crypto.subtle.exportKey('raw', serverKeys.publicKey)) as ArrayBuffer,
  )
  const uaKey = await crypto.subtle.importKey(
    'raw',
    uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  )
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaKey } as Parameters<SubtleCrypto['deriveBits']>[0],
      serverKeys.privateKey,
      256,
    ),
  )

  // RFC 8291 §3.4: combine the shared secret with the browser's auth secret …
  const keyInfo = concat(utf8('WebPush: info\0'), uaPublic, asPublic)
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32)
  // … then RFC 8188 §2.2: content key and nonce from the random salt.
  const cek = await hkdf(salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, utf8('Content-Encoding: nonce\0'), 12)

  // 0x02 = padding delimiter of the last (and only) record.
  const plaintext = concat(payload, new Uint8Array([2]))
  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, plaintext),
  )

  // Header: salt(16) ‖ record size(4, big-endian) ‖ key id length(1) ‖ key id = server public key.
  const recordSize = new Uint8Array(4)
  new DataView(recordSize.buffer).setUint32(0, 4096)
  return concat(salt, recordSize, new Uint8Array([asPublic.length]), asPublic, ciphertext)
}

export interface SendOptions {
  vapid: VapidKeys
  subject: string
  nowSeconds: number
  /** Seconds the push service keeps the message for an offline phone. */
  ttl: number
  fetcher?: typeof fetch
}

/** Encrypts and posts one message. The caller decides what the status code means. */
export const sendPush = async (
  target: PushTarget,
  message: object,
  options: SendOptions,
): Promise<Response> => {
  const body = await encryptPayload(utf8(JSON.stringify(message)), target)
  const authorization = await vapidAuthorization(
    target.endpoint,
    options.vapid,
    options.subject,
    options.nowSeconds,
  )
  return (options.fetcher ?? fetch)(target.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(options.ttl),
      // Reminders are time-sensitive: ask iOS/Android not to hold them back in low-power mode.
      Urgency: 'high',
    },
    body,
  })
}
