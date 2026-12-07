import { DurableObject } from 'cloudflare:workers'
import type { Env } from './env'
import { LIMITS, type DeviceUpdate } from './validate'
import { generateVapidKeys, sendPush, type VapidKeys } from './webpush'

export type PutResult = 'ok' | 'forbidden' | 'full'
export type DeleteResult = 'ok' | 'forbidden'

// Free plan: 50 outgoing requests per invocation; leave headroom.
const BATCH = 40
// A reminder delivered hours late is noise: drop it instead (e.g. after an outage).
const MAX_LATE_MS = 3 * 3600_000
// Push services keep a message this long for a phone that is offline.
const TTL_SECONDS = 4 * 3600
const MAX_ATTEMPTS = 3
// A device that has not opened the app for this long is gone (reinstalled, lost phone).
const STALE_DEVICE_MS = 90 * 86_400_000

interface DueRow extends Record<string, SqlStorageValue> {
  id: number
  at: number
  message: string
  attempts: number
  device: string
  endpoint: string
  p256dh: string
  auth: string
}

/**
 * The only stateful part: devices, their notification schedule and the VAPID key pair, in this
 * object's SQLite. A single instance is enough for a family; its alarm fires at the next due time.
 */
export class Scheduler extends DurableObject<Env> {
  private readonly sql: SqlStorage
  private vapid: Promise<VapidKeys> | null = null

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        message TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS items_at ON items (at);
      CREATE INDEX IF NOT EXISTS items_device ON items (device_id);
    `)
  }

  /** Generated once on first use and kept forever: changing it would break every subscription. */
  private vapidKeys(): Promise<VapidKeys> {
    this.vapid ??= (async () => {
      const row = this.sql.exec<{ v: string }>(`SELECT v FROM meta WHERE k = 'vapid'`).toArray()[0]
      if (row) return JSON.parse(row.v) as VapidKeys
      const keys = await generateVapidKeys()
      this.sql.exec(`INSERT INTO meta (k, v) VALUES ('vapid', ?)`, JSON.stringify(keys))
      return keys
    })()
    return this.vapid
  }

  async publicKey(): Promise<string> {
    return (await this.vapidKeys()).publicKey
  }

  /** Creates the device or replaces its subscription and whole schedule. */
  async putDevice(
    id: string,
    tokenHash: string,
    update: DeviceUpdate,
    now: number,
  ): Promise<PutResult> {
    const existing = this.sql
      .exec<{ token_hash: string }>(`SELECT token_hash FROM devices WHERE id = ?`, id)
      .toArray()[0]
    if (existing && existing.token_hash !== tokenHash) return 'forbidden'
    this.removeStaleDevices(now)
    if (!existing) {
      const { n } = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM devices`).one()
      if (n >= LIMITS.devices) return 'full'
    }
    const { endpoint, p256dh, auth } = update.subscription
    this.ctx.storage.transactionSync(() => {
      // Same phone registered again under a new id (reinstall): keep one copy, no duplicates.
      for (const { id: other } of this.sql
        .exec<{ id: string }>(`SELECT id FROM devices WHERE endpoint = ? AND id <> ?`, endpoint, id)
        .toArray())
        this.deleteRows(other)
      this.sql.exec(
        `INSERT INTO devices (id, token_hash, endpoint, p256dh, auth, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           endpoint = excluded.endpoint, p256dh = excluded.p256dh,
           auth = excluded.auth, updated_at = excluded.updated_at`,
        id,
        tokenHash,
        endpoint,
        p256dh,
        auth,
        now,
      )
      this.sql.exec(`DELETE FROM items WHERE device_id = ?`, id)
      for (const { at, ...message } of update.items)
        this.sql.exec(
          `INSERT INTO items (device_id, at, message) VALUES (?, ?, ?)`,
          id,
          at,
          JSON.stringify(message),
        )
    })
    await this.armAlarm()
    return 'ok'
  }

  async deleteDevice(id: string, tokenHash: string): Promise<DeleteResult> {
    const existing = this.sql
      .exec<{ token_hash: string }>(`SELECT token_hash FROM devices WHERE id = ?`, id)
      .toArray()[0]
    if (!existing) return 'ok'
    if (existing.token_hash !== tokenHash) return 'forbidden'
    this.ctx.storage.transactionSync(() => this.deleteRows(id))
    await this.armAlarm()
    return 'ok'
  }

  override async alarm(): Promise<void> {
    const now = Date.now()
    const due = this.sql
      .exec<DueRow>(
        `SELECT i.id, i.at, i.message, i.attempts, d.id AS device, d.endpoint, d.p256dh, d.auth
         FROM items i JOIN devices d ON d.id = i.device_id
         WHERE i.at <= ? ORDER BY i.at LIMIT ?`,
        now + 5_000,
        BATCH,
      )
      .toArray()
    const vapid = due.length > 0 ? await this.vapidKeys() : null
    const results = await Promise.all(
      due.map(async (row) => {
        if (!vapid || now - row.at > MAX_LATE_MS) return { row, status: 'drop' as const }
        try {
          const res = await sendPush(row, JSON.parse(row.message) as object, {
            vapid,
            subject: this.env.VAPID_SUBJECT,
            nowSeconds: Math.floor(now / 1000),
            ttl: TTL_SECONDS,
          })
          return { row, status: res.status }
        } catch {
          return { row, status: 0 }
        }
      }),
    )
    this.ctx.storage.transactionSync(() => {
      for (const { row, status } of results) {
        if (status === 404 || status === 410) {
          // The phone unsubscribed or the app was removed: forget the device.
          this.deleteRows(row.device)
        } else if (
          status === 0 ||
          status === 429 ||
          (typeof status === 'number' && status >= 500)
        ) {
          // Network or push-service trouble: retry with backoff, then give up.
          if (row.attempts + 1 >= MAX_ATTEMPTS)
            this.sql.exec(`DELETE FROM items WHERE id = ?`, row.id)
          else
            this.sql.exec(
              `UPDATE items SET attempts = attempts + 1, at = ? WHERE id = ?`,
              now + 60_000 * 2 ** (row.attempts + 1),
              row.id,
            )
        } else {
          // Delivered, too late, or rejected as malformed (4xx) — retrying would not help.
          this.sql.exec(`DELETE FROM items WHERE id = ?`, row.id)
        }
      }
    })
    await this.armAlarm()
  }

  private deleteRows(deviceId: string) {
    this.sql.exec(`DELETE FROM items WHERE device_id = ?`, deviceId)
    this.sql.exec(`DELETE FROM devices WHERE id = ?`, deviceId)
  }

  private removeStaleDevices(now: number) {
    for (const { id } of this.sql
      .exec<{ id: string }>(`SELECT id FROM devices WHERE updated_at < ?`, now - STALE_DEVICE_MS)
      .toArray())
      this.deleteRows(id)
  }

  /** Points the alarm at the earliest pending notification (or clears it). */
  private async armAlarm() {
    const { next } = this.sql
      .exec<{ next: number | null }>(`SELECT MIN(at) AS next FROM items`)
      .one()
    if (next === null) {
      await this.ctx.storage.deleteAlarm()
      return
    }
    await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1_000))
  }
}
