import { fromBase64Url } from './base64url'
import type { PushTarget } from './webpush'

/** One notification to show at `at` (epoch ms). Text is already in the user's language. */
export interface ScheduleItem {
  at: number
  title: string
  body: string
  /** Same tag = the newer notification replaces the older one on the phone. */
  tag: string
  /** Path inside the app (relative to its scope) to open on tap. */
  url: string
}

export interface DeviceUpdate {
  subscription: PushTarget
  items: ScheduleItem[]
}

// A family app: small limits keep a misbehaving or hostile client from filling the storage.
export const LIMITS = {
  devices: 20,
  items: 400,
  title: 120,
  body: 300,
  tag: 64,
  url: 200,
  horizonMs: 100 * 86_400_000,
  bodyBytes: 256 * 1024,
} as const

// Only the real browser push services — the server must never post to arbitrary URLs.
const PUSH_HOSTS = [
  'push.apple.com',
  'fcm.googleapis.com',
  'push.services.mozilla.com',
  'notify.windows.com',
]

const ID = /^[A-Za-z0-9_-]{16,64}$/
const TAG = /^[A-Za-z0-9_.:-]{1,64}$/
const URL_PATH = /^[A-Za-z0-9_\-/]{0,200}$/

export const isDeviceId = (value: string): boolean => ID.test(value)
export const isToken = (value: string): boolean => /^[A-Za-z0-9_-]{32,128}$/.test(value)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const decodedLength = (value: unknown): number => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return -1
  try {
    return fromBase64Url(value).length
  } catch {
    return -1
  }
}

const parseSubscription = (value: unknown, allowAnyHost: boolean): PushTarget | string => {
  if (!isRecord(value) || !isRecord(value.keys)) return 'subscription: expected an object with keys'
  const { endpoint } = value
  const { p256dh, auth } = value.keys
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return 'subscription.endpoint'
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return 'subscription.endpoint: not a URL'
  }
  const knownHost = PUSH_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))
  if (!allowAnyHost && (url.protocol !== 'https:' || !knownHost))
    return 'subscription.endpoint: unknown push service'
  // Uncompressed P-256 point and a 16-byte secret, as every browser sends them.
  if (decodedLength(p256dh) !== 65) return 'subscription.keys.p256dh'
  if (decodedLength(auth) !== 16) return 'subscription.keys.auth'
  return { endpoint, p256dh: p256dh as string, auth: auth as string }
}

const parseItem = (value: unknown, now: number): ScheduleItem | string => {
  if (!isRecord(value)) return 'item: expected an object'
  const { at, title, body, tag, url } = value
  if (typeof at !== 'number' || !Number.isInteger(at)) return 'item.at'
  if (at > now + LIMITS.horizonMs) return 'item.at: too far ahead'
  if (typeof title !== 'string' || title.length === 0 || title.length > LIMITS.title)
    return 'item.title'
  if (typeof body !== 'string' || body.length > LIMITS.body) return 'item.body'
  if (typeof tag !== 'string' || !TAG.test(tag)) return 'item.tag'
  if (typeof url !== 'string' || !URL_PATH.test(url) || url.startsWith('/')) return 'item.url'
  return { at, title, body, tag, url }
}

/** Validated request body, or the reason it was rejected. Items already in the past are dropped. */
export const parseDeviceUpdate = (
  value: unknown,
  now: number,
  allowAnyHost: boolean,
): DeviceUpdate | string => {
  if (!isRecord(value)) return 'body: expected an object'
  const subscription = parseSubscription(value.subscription, allowAnyHost)
  if (typeof subscription === 'string') return subscription
  if (!Array.isArray(value.items) || value.items.length > LIMITS.items) return 'items'
  const items: ScheduleItem[] = []
  for (const raw of value.items) {
    const item = parseItem(raw, now)
    if (typeof item === 'string') return item
    if (item.at > now) items.push(item)
  }
  return { subscription, items }
}
