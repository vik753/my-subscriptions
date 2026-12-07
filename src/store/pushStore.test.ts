import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHobby, type Hobby } from '../domain'
import * as push from '../services/push'
import { resetAppStore, useApp } from './appStore'
import { localClock } from './clock'
import { createMemoryMeta, createMemoryStorage } from './persistence/storage'
import { buildPushItems, resetPushStore, startPush, usePush } from './pushStore'

vi.mock('../services/push', async (importOriginal) => {
  const real = await importOriginal<typeof push>()
  return {
    ...real,
    pushApiUrl: vi.fn(() => 'https://push.test'),
    notificationPermission: vi.fn(() => 'granted'),
    requestPermission: vi.fn(() => Promise.resolve('granted')),
    subscribe: vi.fn(),
    currentSubscription: vi.fn(),
    unsubscribe: vi.fn(() => Promise.resolve()),
    putSchedule: vi.fn(() => Promise.resolve()),
    deleteDevice: vi.fn(() => Promise.resolve()),
  }
})

const m = vi.mocked(push)
const subscription = { endpoint: 'https://web.push.apple.com/abc' } as PushSubscription
const initial = useApp.getState()

// 2026-12-07 is a Monday.
const yoga = (over: Partial<Hobby> = {}): Hobby => ({
  ...createHobby({
    id: 'yoga-1',
    name: 'Yoga',
    start: '2026-12-07',
    times: { 0: '18:00' },
    durs: { 0: 60 },
    currency: 'UAH',
    sessions: 1,
    price: 100000,
    paymentDate: '2026-12-01',
    updatedAt: '2026-12-01T00:00:00Z',
  }),
  ...over,
})

beforeEach(async () => {
  vi.clearAllMocks()
  m.putSchedule.mockReset().mockResolvedValue(undefined)
  m.subscribe.mockResolvedValue(subscription)
  m.currentSubscription.mockResolvedValue(subscription)
  m.notificationPermission.mockReturnValue('granted')
  m.requestPermission.mockResolvedValue('granted')
  resetPushStore()
  resetAppStore(initial)
  await useApp.getState().load(createMemoryStorage(), 'en')
  vi.spyOn(localClock, 'now').mockReturnValue('2026-12-07T13:00')
})

afterEach(() => vi.restoreAllMocks())

const addYoga = () =>
  useApp.getState().addHobby({
    id: 'yoga-1',
    name: 'Yoga',
    start: '2026-12-07',
    times: { 0: '18:00' },
    durs: { 0: 60 },
    currency: 'UAH',
    sessions: 1,
    price: 100000,
    paymentDate: '2026-12-01',
  })

describe('buildPushItems', () => {
  it('turns the plan into texts in the app language, local times into instants', () => {
    const items = buildPushItems(
      [yoga()],
      'en',
      { beforeMinutes: 30, attendance: true },
      '2026-12-07T13:00',
    )
    expect(items.slice(0, 3)).toEqual([
      {
        at: new Date(2026, 11, 7, 17, 30).getTime(),
        title: 'Yoga',
        body: 'Starts at 18:00 · last paid session',
        tag: 'before:yoga-1:2026-12-07',
        url: 'hobby/yoga-1',
      },
      {
        at: new Date(2026, 11, 7, 19, 5).getTime(),
        title: 'Yoga',
        body: 'Did you go? Tap to mark it. That was the last paid session — time to renew.',
        tag: 'attendance:yoga-1:2026-12-07',
        url: '',
      },
      expect.objectContaining({ body: 'Starts at 18:00 · not paid' }),
    ])
  })

  it('writes Russian and Ukrainian texts', () => {
    const opts = { beforeMinutes: 15, attendance: false } as const
    expect(buildPushItems([yoga()], 'ru', opts, '2026-12-07T13:00')[1]?.body).toBe(
      'Начало в 18:00 · не оплачено',
    )
    expect(buildPushItems([yoga()], 'uk', opts, '2026-12-07T13:00')[0]?.body).toBe(
      'Початок о 18:00 · останнє оплачене заняття',
    )
  })

  it('keeps tags and links inside what the server accepts', () => {
    const [item] = buildPushItems(
      [yoga({ id: 'a b/ç' })],
      'en',
      { beforeMinutes: 30, attendance: false },
      '2026-12-07T13:00',
    )
    expect(item?.tag).toBe('before:a_b__:2026-12-07')
    expect(item?.url).toBe('hobby/a_b/_')
  })
})

describe('usePush', () => {
  it('enable asks for permission, subscribes and uploads the schedule', async () => {
    useApp.getState().addHobby({
      ...yoga(),
      sessions: 1,
      price: 1,
      paymentDate: '2026-12-01',
      times: { 0: '18:00' },
      durs: { 0: 60 },
    })
    expect(await usePush.getState().enable()).toBe(true)
    expect(m.requestPermission).toHaveBeenCalled()
    expect(m.subscribe).toHaveBeenCalledWith('https://push.test')
    const { prefs } = usePush.getState()
    expect(prefs.enabled).toBe(true)
    expect(prefs.device?.id).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(m.putSchedule).toHaveBeenCalledTimes(1)
    const [, device, sub, items] = m.putSchedule.mock.calls[0] ?? []
    expect(device).toBe(prefs.device)
    expect(sub).toBe(subscription)
    expect(items?.length).toBeGreaterThan(0)
  })

  it('stays off when permission is refused', async () => {
    m.requestPermission.mockResolvedValue('denied')
    expect(await usePush.getState().enable()).toBe(false)
    expect(usePush.getState().prefs.enabled).toBe(false)
    expect(usePush.getState().permission).toBe('denied')
    expect(m.subscribe).not.toHaveBeenCalled()
  })

  it('stays off when the server cannot be reached', async () => {
    m.subscribe.mockRejectedValue(new Error('offline'))
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(await usePush.getState().enable()).toBe(false)
    expect(usePush.getState().prefs.enabled).toBe(false)
  })

  it('skips an upload identical to the last one, and sends changes', async () => {
    addYoga()
    await usePush.getState().enable()
    await usePush.getState().sync()
    expect(m.putSchedule).toHaveBeenCalledTimes(1)
    usePush.getState().update({ beforeMinutes: 60 })
    await usePush.getState().sync()
    expect(m.putSchedule).toHaveBeenCalledTimes(2)
    expect(usePush.getState().prefs.beforeMinutes).toBe(60)
  })

  it('starts a new device when the server rejects the token', async () => {
    addYoga()
    await usePush.getState().enable()
    const first = usePush.getState().prefs.device
    m.putSchedule.mockRejectedValueOnce(new push.PushForbiddenError('no'))
    usePush.getState().update({ attendance: false })
    await usePush.getState().sync()
    expect(usePush.getState().prefs.device?.id).not.toBe(first?.id)
    expect(m.putSchedule).toHaveBeenLastCalledWith(
      'https://push.test',
      usePush.getState().prefs.device,
      subscription,
      expect.any(Array),
    )
  })

  it('does not upload while permission is revoked in the system settings', async () => {
    addYoga()
    await usePush.getState().enable()
    m.notificationPermission.mockReturnValue('denied')
    usePush.getState().update({ beforeMinutes: 15 })
    expect(await usePush.getState().sync()).toBe(false)
    expect(m.putSchedule).toHaveBeenCalledTimes(1)
    expect(usePush.getState().permission).toBe('denied')
  })

  it('disable forgets the device on the server and unsubscribes', async () => {
    await usePush.getState().enable()
    const device = usePush.getState().prefs.device
    await usePush.getState().disable()
    expect(m.deleteDevice).toHaveBeenCalledWith('https://push.test', device)
    expect(m.unsubscribe).toHaveBeenCalled()
    expect(usePush.getState().prefs).toMatchObject({ enabled: false, device: null })
  })
})

describe('startPush', () => {
  it('loads saved prefs, uploads, and uploads again after a data change', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const meta = createMemoryMeta({
      enabled: true,
      beforeMinutes: 15,
      attendance: true,
      device: { id: 'd'.repeat(22), token: 't'.repeat(43) },
    })
    const stop = startPush(meta)
    await vi.waitFor(() => expect(m.putSchedule).toHaveBeenCalledTimes(1))
    expect(usePush.getState().prefs.beforeMinutes).toBe(15)
    useApp.getState().addHobby({
      ...yoga(),
      sessions: 1,
      price: 1,
      paymentDate: '2026-12-01',
      times: { 0: '18:00' },
      durs: { 0: 60 },
    })
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.waitFor(() => expect(m.putSchedule).toHaveBeenCalledTimes(2))
    usePush.getState().update({ attendance: false })
    await vi.waitFor(() => expect(meta.value).toMatchObject({ attendance: false }))
    stop()
    vi.useRealTimers()
  })
})
