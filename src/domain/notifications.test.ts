import { describe, expect, it } from 'vitest'
import { cancelSession, createHobby, markSession, moveSession } from './mutations'
import { planNotifications, type NotificationOptions } from './notifications'
import type { HHMM, Hobby, Weekday } from './types'

// 2026-12-07 is a Monday.
const NOW = '2026-12-07T13:00'
const OPTS: NotificationOptions = {
  beforeMinutes: 30,
  attendance: true,
  horizonDays: 8,
  limit: 100,
}

const hobby = (
  over: { id?: string; name?: string; start?: string; sessions?: number } = {},
  days: Partial<Record<Weekday, HHMM>> = { 0: '18:00' },
  dur = 60,
): Hobby =>
  createHobby({
    id: over.id ?? 'h1',
    name: over.name ?? 'Yoga',
    start: over.start ?? '2026-12-07',
    times: days,
    durs: Object.fromEntries(Object.keys(days).map((d) => [d, dur])),
    currency: 'UAH',
    sessions: over.sessions ?? 4,
    price: 100000,
    paymentDate: '2026-12-01',
    updatedAt: '2026-12-01T00:00:00Z',
  })

const brief = (list: ReturnType<typeof planNotifications>) =>
  list.map((n) => `${n.kind} ${n.at} ${n.sessionKey}`)

describe('which sessions get notifications', () => {
  it('a future session gets a reminder before it and the attendance question 5 minutes after its end', () => {
    expect(brief(planNotifications([hobby()], NOW, { ...OPTS, horizonDays: 1 }))).toEqual([
      'before 2026-12-07T17:30 2026-12-07',
      'attendance 2026-12-07T19:05 2026-12-07',
    ])
  })

  it('marked sessions get none', () => {
    let h = hobby({}, { 0: '18:00' })
    h = markSession(h, '2026-12-07', 'attended')
    h = cancelSession(h, '2026-12-14', true, NOW)
    expect(brief(planNotifications([h], NOW, { ...OPTS, horizonDays: 15 }))).toEqual([
      'before 2026-12-21T17:30 2026-12-21',
      'attendance 2026-12-21T19:05 2026-12-21',
    ])
  })

  it('a pending session (ended, no mark) gets none', () => {
    const h = hobby({ start: '2026-11-30' })
    expect(brief(planNotifications([h], '2026-12-07T19:30', { ...OPTS, horizonDays: 1 }))).toEqual(
      [],
    )
  })

  it('a session that ended a moment ago (pending) gets no question, even within the 5 minutes', () => {
    expect(planNotifications([hobby()], '2026-12-07T19:02', { ...OPTS, horizonDays: 1 })).toEqual(
      [],
    )
  })

  it('a session that ends exactly now gets no attendance question', () => {
    expect(planNotifications([hobby()], '2026-12-07T19:00', { ...OPTS, horizonDays: 1 })).toEqual(
      [],
    )
  })

  it('no hobbies, or a hobby without a schedule, give nothing', () => {
    expect(planNotifications([], NOW, OPTS)).toEqual([])
    expect(planNotifications([hobby({}, {})], NOW, OPTS)).toEqual([])
  })
})

describe('before-session reminders', () => {
  it('come beforeMinutes before the start', () => {
    const at = planNotifications([hobby()], NOW, { ...OPTS, beforeMinutes: 60, attendance: false })
    expect(at.map((n) => n.at)).toEqual(['2026-12-07T17:00', '2026-12-14T17:00'])
  })

  it('are skipped when their time has already passed, even if the session has not started', () => {
    expect(
      brief(planNotifications([hobby()], '2026-12-07T17:45', { ...OPTS, horizonDays: 1 })),
    ).toEqual(['attendance 2026-12-07T19:05 2026-12-07'])
  })

  it('are skipped exactly at their time', () => {
    expect(
      brief(planNotifications([hobby()], '2026-12-07T17:30', { ...OPTS, horizonDays: 1 })),
    ).toEqual(['attendance 2026-12-07T19:05 2026-12-07'])
  })

  it('are off with beforeMinutes 0', () => {
    expect(
      planNotifications([hobby()], NOW, { ...OPTS, beforeMinutes: 0, horizonDays: 1 }).map(
        (n) => n.kind,
      ),
    ).toEqual(['attendance'])
  })
})

describe('attendance questions', () => {
  it('are off when attendance is false', () => {
    expect(
      planNotifications([hobby()], NOW, { ...OPTS, attendance: false }).map((n) => n.kind),
    ).toEqual(['before', 'before'])
  })
})

describe('horizon and limit', () => {
  it('drops notifications later than now + horizonDays; exactly at the boundary is kept', () => {
    const h = hobby({}, { 0: '13:30' }, 30)
    // Today's reminder is due exactly now (skipped); next week's is exactly at the boundary.
    expect(brief(planNotifications([h], NOW, { ...OPTS, horizonDays: 7 }))).toEqual([
      'attendance 2026-12-07T14:05 2026-12-07',
      'before 2026-12-14T13:00 2026-12-14',
    ])
  })

  it('limit keeps the earliest', () => {
    expect(brief(planNotifications([hobby()], NOW, { ...OPTS, limit: 2 }))).toEqual([
      'before 2026-12-07T17:30 2026-12-07',
      'attendance 2026-12-07T19:05 2026-12-07',
    ])
  })
})

describe('moved sessions', () => {
  it('use the new date and time and keep the original key', () => {
    const h = moveSession(hobby(), '2026-12-07', { date: '2026-12-08', time: '10:00' })
    expect(brief(planNotifications([h], NOW, { ...OPTS, horizonDays: 2 }))).toEqual([
      'before 2026-12-08T09:30 2026-12-07',
      'attendance 2026-12-08T11:05 2026-12-07',
    ])
    expect(planNotifications([h], NOW, OPTS)[0]).toMatchObject({
      date: '2026-12-08',
      time: '10:00',
    })
  })
})

describe('paid status and the last paid session', () => {
  it('marks paid and unpaid sessions and flags only the last paid one', () => {
    const h = hobby({ sessions: 2 })
    const list = planNotifications([h], NOW, { ...OPTS, attendance: false, horizonDays: 21 })
    expect(list.map((n) => [n.sessionKey, n.status, n.lastPaid])).toEqual([
      ['2026-12-07', 'paid', false],
      ['2026-12-14', 'paid', true],
      ['2026-12-21', 'unpaid', false],
    ])
    expect(list[0]).toMatchObject({ hobbyId: 'h1', hobbyName: 'Yoga' })
  })

  it('no session is flagged when the last paid one is already pending', () => {
    const h = hobby({ start: '2026-11-30', sessions: 1 })
    const list = planNotifications([h], NOW, { ...OPTS, horizonDays: 7 })
    expect(list.length).toBeGreaterThan(0)
    expect(list.every((n) => !n.lastPaid && n.status === 'unpaid')).toBe(true)
  })
})

describe('order', () => {
  it('sorts by time across hobbies; ties keep hobby order and "before" ahead of "attendance"', () => {
    const a = hobby({ id: 'a', name: 'A' }, { 0: '18:00' }, 30)
    // B starts when A ends: B's reminder (17:30 with 60 min) … and B's start 18:30 = A's end.
    const b = hobby({ id: 'b', name: 'B' }, { 0: '18:30' }, 60)
    const list = planNotifications([a, b], NOW, { ...OPTS, beforeMinutes: 60, horizonDays: 1 })
    expect(list.map((n) => `${n.hobbyId} ${n.kind} ${n.at}`)).toEqual([
      'a before 2026-12-07T17:00',
      'b before 2026-12-07T17:30',
      'a attendance 2026-12-07T18:35',
      'b attendance 2026-12-07T19:35',
    ])
    const tie = hobby({ id: 'c' }, { 0: '18:00' }, 60)
    const same = planNotifications([b, tie], NOW, { ...OPTS, beforeMinutes: 30, horizonDays: 1 })
    expect(same.map((n) => `${n.hobbyId} ${n.kind} ${n.at}`).slice(0, 2)).toEqual([
      'c before 2026-12-07T17:30',
      'b before 2026-12-07T18:00',
    ])
  })
})

describe('equal times', () => {
  it('keep the hobby list order', () => {
    const x = hobby({ id: 'x' })
    const y = hobby({ id: 'y' })
    const list = planNotifications([y, x], NOW, { ...OPTS, horizonDays: 1 })
    expect(list.map((n) => `${n.hobbyId} ${n.kind}`)).toEqual([
      'y before',
      'x before',
      'y attendance',
      'x attendance',
    ])
  })
})

describe('time arithmetic across day, month and year boundaries', () => {
  it('a late session asks after midnight; an early reminder falls on the previous day', () => {
    const late = hobby({ start: '2026-12-31' }, { 3: '23:30' }, 60)
    expect(
      brief(planNotifications([late], '2026-12-31T12:00', { ...OPTS, horizonDays: 1 })),
    ).toEqual(['before 2026-12-31T23:00 2026-12-31', 'attendance 2027-01-01T00:35 2026-12-31'])
    const early = hobby({ start: '2027-01-01' }, { 4: '00:15' }, 45)
    expect(
      brief(planNotifications([early], '2026-12-31T12:00', { ...OPTS, horizonDays: 1 })),
    ).toEqual(['before 2026-12-31T23:45 2027-01-01', 'attendance 2027-01-01T01:05 2027-01-01'])
  })
})
