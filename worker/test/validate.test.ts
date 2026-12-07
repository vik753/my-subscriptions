import { describe, expect, it } from 'vitest'
import { toBase64Url } from '../src/base64url'
import { isDeviceId, isToken, LIMITS, parseDeviceUpdate } from '../src/validate'

const NOW = 1_800_000_000_000
const key65 = toBase64Url(new Uint8Array(65).fill(4))
const key16 = toBase64Url(new Uint8Array(16).fill(1))
const subscription = {
  endpoint: 'https://web.push.apple.com/QGuQyavXutnMH',
  keys: { p256dh: key65, auth: key16 },
}
const item = {
  at: NOW + 60_000,
  title: 'Yoga',
  body: 'Starts at 18:00',
  tag: 'b:h1:2026-12-07',
  url: 'hobby/h1',
}

describe('parseDeviceUpdate', () => {
  it('accepts a valid subscription and schedule', () => {
    expect(parseDeviceUpdate({ subscription, items: [item] }, NOW, false)).toEqual({
      subscription: { endpoint: subscription.endpoint, p256dh: key65, auth: key16 },
      items: [item],
    })
  })

  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://wns2-par02p.notify.windows.com/w/?token=abc',
  ])('accepts the push service %s', (endpoint) => {
    expect(
      typeof parseDeviceUpdate(
        { subscription: { ...subscription, endpoint }, items: [] },
        NOW,
        false,
      ),
    ).toBe('object')
  })

  it.each([
    'https://evil.example.com/push',
    'http://web.push.apple.com/abc',
    'https://push.apple.com.evil.com/abc',
    'not a url',
  ])('rejects the endpoint %s', (endpoint) => {
    expect(
      parseDeviceUpdate({ subscription: { ...subscription, endpoint }, items: [] }, NOW, false),
    ).toMatch(/endpoint/)
  })

  it('allows any endpoint only in local test mode', () => {
    const local = { ...subscription, endpoint: 'http://127.0.0.1:9999/push' }
    expect(typeof parseDeviceUpdate({ subscription: local, items: [] }, NOW, true)).toBe('object')
  })

  it('rejects malformed keys', () => {
    const bad = { ...subscription, keys: { p256dh: key16, auth: key16 } }
    expect(parseDeviceUpdate({ subscription: bad, items: [] }, NOW, false)).toBe(
      'subscription.keys.p256dh',
    )
    const bad2 = { ...subscription, keys: { p256dh: key65, auth: 'x!' } }
    expect(parseDeviceUpdate({ subscription: bad2, items: [] }, NOW, false)).toBe(
      'subscription.keys.auth',
    )
  })

  it('drops items already in the past', () => {
    const past = { ...item, at: NOW - 1 }
    expect(parseDeviceUpdate({ subscription, items: [past, item] }, NOW, false)).toMatchObject({
      items: [item],
    })
  })

  it.each([
    [{ at: 1.5 }, 'item.at'],
    [{ at: NOW + LIMITS.horizonMs + 1 }, 'item.at: too far ahead'],
    [{ title: '' }, 'item.title'],
    [{ title: 'x'.repeat(LIMITS.title + 1) }, 'item.title'],
    [{ body: 'x'.repeat(LIMITS.body + 1) }, 'item.body'],
    [{ tag: 'a b' }, 'item.tag'],
    [{ url: '/absolute' }, 'item.url'],
    [{ url: 'https://evil.example.com' }, 'item.url'],
  ])('rejects item %o', (patch, error) => {
    expect(parseDeviceUpdate({ subscription, items: [{ ...item, ...patch }] }, NOW, false)).toBe(
      error,
    )
  })

  it('limits the number of items', () => {
    const items = Array.from({ length: LIMITS.items + 1 }, () => item)
    expect(parseDeviceUpdate({ subscription, items }, NOW, false)).toBe('items')
  })

  it('rejects a body that is not an object', () => {
    expect(parseDeviceUpdate(null, NOW, false)).toBe('body: expected an object')
    expect(parseDeviceUpdate({ items: [] }, NOW, false)).toMatch(/^subscription/)
  })
})

describe('ids and tokens', () => {
  it('accepts random base64url ids and tokens only', () => {
    expect(isDeviceId('aZ09_-aZ09_-aZ09')).toBe(true)
    expect(isDeviceId('short')).toBe(false)
    expect(isDeviceId('../../etc/passwd/xx')).toBe(false)
    expect(isToken('t'.repeat(43))).toBe(true)
    expect(isToken('t'.repeat(31))).toBe(false)
  })
})
