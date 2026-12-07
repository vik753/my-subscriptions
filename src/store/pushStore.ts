import { create } from 'zustand'
import { planNotifications, type Hobby, type LocalDateTime } from '../domain'
import { messages, type Language } from '../i18n'
import {
  currentSubscription,
  deleteDevice,
  newDevice,
  notificationPermission,
  PushForbiddenError,
  pushApiUrl,
  putSchedule,
  requestPermission,
  subscribe,
  unsubscribe,
  type PushDevice,
  type PushItem,
} from '../services/push'
import { useApp } from './appStore'
import { localClock } from './clock'
import type { MetaStorage } from './persistence/storage'

export type BeforeMinutes = 0 | 15 | 30 | 60

/** Per phone, never backed up: each phone of the family subscribes on its own. */
export interface PushPrefs {
  enabled: boolean
  beforeMinutes: BeforeMinutes
  attendance: boolean
  device: PushDevice | null
}

export const DEFAULT_PUSH_PREFS: PushPrefs = {
  enabled: false,
  beforeMinutes: 30,
  attendance: true,
  device: null,
}

// The app re-uploads the schedule every time it opens; six weeks covers long breaks between opens.
const HORIZON_DAYS = 42
const LIMIT = 300
const DEBOUNCE_MS = 1_500

const toEpoch = (at: LocalDateTime): number => {
  const [date = '', time = ''] = at.split('T')
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number)
  const [h = 0, min = 0] = time.split(':').map(Number)
  // Local wall-clock time → instant, using the phone's time zone (DST included).
  return new Date(y, m - 1, d, h, min).getTime()
}

const safe = (value: string, pattern: RegExp, max: number) =>
  value.replace(pattern, '_').slice(0, max)

/** What the server should show and when, in the app's language. */
export const buildPushItems = (
  hobbies: readonly Hobby[],
  language: Language,
  prefs: Pick<PushPrefs, 'beforeMinutes' | 'attendance'>,
  now: LocalDateTime,
): PushItem[] => {
  const t = messages[language]
  return planNotifications(hobbies, now, {
    beforeMinutes: prefs.beforeMinutes,
    attendance: prefs.attendance,
    horizonDays: HORIZON_DAYS,
    limit: LIMIT,
  }).map((n) => ({
    at: toEpoch(n.at),
    title: n.hobbyName.slice(0, 120) || t.title,
    body:
      n.kind === 'before'
        ? t.pushBefore(n.time, n.status === 'unpaid', n.lastPaid)
        : t.pushAttend(n.lastPaid),
    tag: safe(`${n.kind}:${n.hobbyId}:${n.sessionKey}`, /[^A-Za-z0-9_.:-]/g, 64),
    // The attendance question opens the app itself: its open check asks about the session.
    url: n.kind === 'before' ? safe(`hobby/${n.hobbyId}`, /[^A-Za-z0-9_\-/]/g, 200) : '',
  }))
}

interface PushState {
  prefs: PushPrefs
  permission: NotificationPermission
  busy: boolean
  /** From a tap: asks for permission, subscribes and uploads the schedule. */
  enable: () => Promise<boolean>
  disable: () => Promise<void>
  update: (patch: Partial<Pick<PushPrefs, 'beforeMinutes' | 'attendance'>>) => void
  /** Uploads the schedule if it changed since the last upload. */
  sync: () => Promise<boolean>
}

let meta: MetaStorage | null = null
// What the server already has (subscription endpoint + items) — skip identical uploads.
let lastSent = ''
let running: Promise<boolean> | null = null

const save = (prefs: PushPrefs) => {
  usePush.setState({ prefs })
  void meta?.save(prefs).catch((e: unknown) => console.warn('push prefs not saved', e))
}

const upload = async (): Promise<boolean> => {
  const api = pushApiUrl()
  const { prefs } = usePush.getState()
  if (!api || !prefs.enabled || !prefs.device) return false
  const permission = notificationPermission()
  usePush.setState({ permission })
  if (permission !== 'granted') return false
  const subscription = (await currentSubscription()) ?? (await subscribe(api))
  const { hobbies, settings } = useApp.getState().data
  const items = buildPushItems(hobbies, settings.language, prefs, localClock.now())
  const key = JSON.stringify([subscription.endpoint, prefs.device.id, items])
  if (key === lastSent) return true
  try {
    await putSchedule(api, prefs.device, subscription, items)
  } catch (e) {
    if (!(e instanceof PushForbiddenError)) throw e
    // Another phone claimed this id (practically impossible) or the server was reset: start over.
    const device = newDevice()
    save({ ...prefs, device })
    await putSchedule(api, device, subscription, items)
    lastSent = JSON.stringify([subscription.endpoint, device.id, items])
    return true
  }
  lastSent = key
  return true
}

export const usePush = create<PushState>((set, get) => ({
  prefs: DEFAULT_PUSH_PREFS,
  permission: notificationPermission(),
  busy: false,

  enable: async () => {
    const api = pushApiUrl()
    if (!api) return false
    set({ busy: true })
    try {
      const permission = await requestPermission()
      set({ permission })
      if (permission !== 'granted') return false
      await subscribe(api)
      save({ ...get().prefs, enabled: true, device: get().prefs.device ?? newDevice() })
      lastSent = ''
      return await get().sync()
    } catch (e) {
      console.warn('push enable failed', e)
      save({ ...get().prefs, enabled: false })
      return false
    } finally {
      set({ busy: false })
    }
  },

  disable: async () => {
    const api = pushApiUrl()
    const { device } = get().prefs
    set({ busy: true })
    save({ ...get().prefs, enabled: false, device: null })
    lastSent = ''
    // Best effort: if the server is unreachable, the push service answers 410 for the dropped
    // subscription and the server forgets the device by itself.
    await Promise.allSettled([
      api && device ? deleteDevice(api, device) : Promise.resolve(),
      unsubscribe(),
    ])
    set({ busy: false })
  },

  update: (patch) => {
    save({ ...get().prefs, ...patch })
    void get().sync()
  },

  sync: () => {
    // One upload at a time; a change during an upload is picked up by the next call.
    running ??= upload()
      .catch((e: unknown) => {
        console.warn('push sync failed', e)
        return false
      })
      .finally(() => {
        running = null
      })
    return running
  },
}))

/**
 * Loads this phone's prefs and keeps the server's schedule up to date: on launch, on every data
 * change, when the app comes back to the front and when the connection returns.
 */
export const startPush = (storage: MetaStorage): (() => void) => {
  meta = storage
  let timer = 0
  let stopped = false
  const later = () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => void usePush.getState().sync(), DEBOUNCE_MS)
  }
  void storage.load().then((stored) => {
    if (stopped) return
    if (stored && typeof stored === 'object')
      usePush.setState({ prefs: { ...DEFAULT_PUSH_PREFS, ...(stored as Partial<PushPrefs>) } })
    void usePush.getState().sync()
  })
  const unsubscribeApp = useApp.subscribe((state, prev) => {
    if (
      state.data.hobbies !== prev.data.hobbies ||
      state.data.settings.language !== prev.data.settings.language
    )
      later()
  })
  const onVisible = () => {
    if (document.visibilityState === 'visible') later()
  }
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('online', later)
  return () => {
    stopped = true
    window.clearTimeout(timer)
    unsubscribeApp()
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('online', later)
  }
}

/** Test helper. */
export const resetPushStore = () => {
  meta = null
  lastSent = ''
  running = null
  usePush.setState({ prefs: DEFAULT_PUSH_PREFS, permission: 'default', busy: false })
}

/** The build knows a push server (VITE_PUSH_API_URL); without one, the feature is hidden. */
export const pushConfigured = (): boolean => pushApiUrl() !== ''

export { pushSupport } from '../services/push'
