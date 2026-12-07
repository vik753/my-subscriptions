import type { Scheduler } from './scheduler'

export interface Env {
  SCHEDULER: DurableObjectNamespace<Scheduler>
  /** Comma-separated origins allowed to call the API from a browser. */
  ALLOWED_ORIGINS: string
  VAPID_SUBJECT: string
  /** "1" only in local tests: lets a fake http push endpoint receive messages. */
  ALLOW_ANY_PUSH_HOST?: string
}
