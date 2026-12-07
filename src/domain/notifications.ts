import { addDays, addMinutes } from './dates'
import { summarize } from './sessions'
import type { HHMM, Hobby, ISODate, LocalDateTime, SessionKey } from './types'

/** The attendance question comes a little after the end, once the session is really over. */
export const ATTENDANCE_DELAY_MINUTES = 5

export interface NotificationOptions {
  /** Minutes before the session start; 0 = no "before" reminders. */
  beforeMinutes: 0 | 15 | 30 | 60
  /** Ask about attendance ATTENDANCE_DELAY_MINUTES after a session ends. */
  attendance: boolean
  /** Only notifications whose `at` <= now + horizonDays days. */
  horizonDays: number
  /** Keep at most this many (the earliest). */
  limit: number
}

export interface PlannedNotification {
  kind: 'before' | 'attendance'
  /** Local 'YYYY-MM-DDTHH:MM' when it should be shown. */
  at: LocalDateTime
  hobbyId: string
  hobbyName: string
  sessionKey: SessionKey
  /** Actual session date/time (after a move). */
  date: ISODate
  time: HHMM
  status: 'paid' | 'unpaid'
  /** This session is the hobby's last session with status 'paid'. */
  lastPaid: boolean
}

/**
 * System notifications this device should show (decision 2026-12-07): a reminder before each
 * upcoming session and the attendance question 5 minutes after it ends. Only sessions still waiting for
 * a mark qualify; the server just delivers them at `at`, so everything is decided here.
 */
export const planNotifications = (
  hobbies: readonly Hobby[],
  now: LocalDateTime,
  options: NotificationOptions,
): PlannedNotification[] => {
  const until = `${addDays(now.slice(0, 10), options.horizonDays)}${now.slice(10)}`
  const planned: PlannedNotification[] = []
  for (const hobby of hobbies) {
    const { sessions } = summarize(hobby, now)
    const lastPaidKey = sessions.findLast((s) => s.status === 'paid')?.key
    for (const s of sessions) {
      if (s.mark || s.pending || (s.status !== 'paid' && s.status !== 'unpaid')) continue
      const base = {
        hobbyId: hobby.id,
        hobbyName: hobby.name,
        sessionKey: s.key,
        date: s.date,
        time: s.time,
        status: s.status,
        lastPaid: s.key === lastPaidKey,
      }
      const start = addMinutes(s.date, s.time, -options.beforeMinutes)
      if (options.beforeMinutes > 0 && start > now && start <= until)
        planned.push({ kind: 'before', at: start, ...base })
      const end = addMinutes(s.date, s.time, s.dur)
      const ask = addMinutes(s.date, s.time, s.dur + ATTENDANCE_DELAY_MINUTES)
      if (options.attendance && end > now && ask <= until)
        planned.push({ kind: 'attendance', at: ask, ...base })
    }
  }
  // Stable sort keeps hobby order, session order and "before" ahead of "attendance" on ties.
  return planned.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).slice(0, options.limit)
}
