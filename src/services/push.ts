/**
 * Web Push plumbing: the browser's push subscription and calls to our push server (worker/).
 * The server only stores what to show and when; everything is decided in the app.
 */

/** One notification for the server to send at `at` (epoch ms). */
export interface PushItem {
  at: number
  title: string
  body: string
  /** The newer notification with the same tag replaces the older one. */
  tag: string
  /** Path inside the app scope to open on tap ('' = the app itself). */
  url: string
}

/** This phone's identity on the push server; the token proves ownership. */
export interface PushDevice {
  id: string
  token: string
}

export type PushSupport = 'ok' | 'needs-install' | 'unsupported'

/** Thrown when the server rejected this device's token — the caller starts a new device. */
export class PushForbiddenError extends Error {}

const READY_TIMEOUT_MS = 10_000

export const pushApiUrl = (): string =>
  (import.meta.env.VITE_PUSH_API_URL ?? '').replace(/\/+$/, '')

/** iOS exposes Web Push only to apps added to the Home Screen (iOS 16.4+). */
export const pushSupport = (ios: boolean, standalone: boolean): PushSupport => {
  const capable =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    'Notification' in window
  if (capable) return 'ok'
  return ios && !standalone ? 'needs-install' : 'unsupported'
}

export const notificationPermission = (): NotificationPermission =>
  typeof Notification === 'undefined' ? 'denied' : Notification.permission

/** Must be called straight from a tap: iOS shows the prompt only inside a user gesture. */
export const requestPermission = (): Promise<NotificationPermission> =>
  Notification.requestPermission()

const toBytes = (base64url: string): Uint8Array<ArrayBuffer> => {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

const randomId = (bytes: number) =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

export const newDevice = (): PushDevice => ({ id: randomId(16), token: randomId(32) })

const registration = async (): Promise<ServiceWorkerRegistration> => {
  let timer = 0
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error('service worker not ready')), READY_TIMEOUT_MS)
  })
  try {
    return await Promise.race([navigator.serviceWorker.ready, timeout])
  } finally {
    window.clearTimeout(timer)
  }
}

const sameKey = (a: ArrayBuffer | null, b: Uint8Array) => {
  if (!a || a.byteLength !== b.length) return false
  const view = new Uint8Array(a)
  return view.every((x, i) => x === b[i])
}

/** Existing subscription for this server's key, or a new one. */
export const subscribe = async (api: string): Promise<PushSubscription> => {
  const res = await fetch(`${api}/vapid-public-key`)
  if (!res.ok) throw new Error(`push server: ${res.status}`)
  const { publicKey } = (await res.json()) as { publicKey: string }
  const key = toBytes(publicKey)
  const reg = await registration()
  const existing = await reg.pushManager.getSubscription()
  if (existing && sameKey(existing.options.applicationServerKey, key)) return existing
  // Subscribed for another server key (server reset): that subscription can never be used.
  await existing?.unsubscribe()
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
}

export const currentSubscription = async (): Promise<PushSubscription | null> =>
  (await registration()).pushManager.getSubscription()

export const unsubscribe = async (): Promise<void> => {
  await (await currentSubscription())?.unsubscribe()
}

const auth = (device: PushDevice) => ({ Authorization: `Bearer ${device.token}` })

/** Replaces this phone's whole schedule on the server. */
export const putSchedule = async (
  api: string,
  device: PushDevice,
  subscription: PushSubscription,
  items: readonly PushItem[],
): Promise<void> => {
  const res = await fetch(`${api}/devices/${device.id}`, {
    method: 'PUT',
    headers: { ...auth(device), 'Content-Type': 'application/json' },
    body: JSON.stringify({ subscription: subscription.toJSON(), items }),
  })
  if (res.status === 403) throw new PushForbiddenError('device token rejected')
  if (!res.ok) throw new Error(`push server: ${res.status}`)
}

export const deleteDevice = async (api: string, device: PushDevice): Promise<void> => {
  const res = await fetch(`${api}/devices/${device.id}`, {
    method: 'DELETE',
    headers: auth(device),
  })
  if (!res.ok && res.status !== 403) throw new Error(`push server: ${res.status}`)
}
