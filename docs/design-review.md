# Design review — PWA handoff

**Status: APPROVED for implementation** (2026-09-25).
Reviewed: `design_handoff_my_subscriptions/` (PWA version: README, prototype, 23 screenshots, tokens, icons, ИНСТРУКЦИЯ.md).

All items of `docs/design-brief-pwa.md` are covered. The brief is now historical; the handoff README is the spec.
**This file overrides the handoff README where they differ.**

## Accepted scope additions (not in the brief)

- Home tab **"All sessions"** — shared month calendar of all hobbies (`22-home-calendar`).
- Duration combo field with presets 30 · 45 · 60 · 90 · 120.
- Motion spec (screens, sheets, inline reveals, toasts) with `prefers-reduced-motion`.

## Decisions (override README)

1. **Attended beyond paid.** README rule 3 says "else → unpaid"; the prototype (`sessions()`) keeps a session marked `attended` as status **attended** even when no paid slot is left. Follow the prototype. Remaining stays floored at 0.
2. **Derived totals.** `Hobby.paid` / `Hobby.price` are not stored — computed from `payments`. Money stored in minor units.
3. **Generation window.** Sessions are generated from `start` until `max(start + weeks, today + 12 weeks)`, where `weeks = max(12, ceil((paid + non-attended marks) / weekdays in the latest segment) + 4) + 2 × segments` (README rule 1 counts from `hobby.start` only, which stops producing future sessions over time).
4. **Per-hobby merge on Drive sync.** Add `updatedAt` (ISO) to `Hobby` and keep tombstones (`deletedHobbies: Record<id, ISO>`) so a hobby deleted on one device is not resurrected by a merge from another.
5. **Manifest colors.** Manifest `theme_color` / `background_color` are static (Nocturne dark). The current scheme is applied at runtime via `<meta name="theme-color">`.
6. **Hosting.** GitHub Pages (per CLAUDE.md), not Vercel as ИНСТРУКЦИЯ.md step 9 suggests. Repo is public (free branch protection + Pages).
7. **Home tabs.** Tabs are shown whenever at least one hobby exists (`01-home` / `12-home-light` were captured without them — `22-home-calendar` and README are correct). Hidden on the empty state.
8. **Move all following — base schedule.** The new segment is built from the segment in effect on the moved session's original date (the prototype used the latest schedule).
9. **Missing duration.** A weekday with a time but no duration defaults to 60 minutes (defensive; the form always sets one).
10. **Edit form without pass fields.** Edit hides _Sessions in pass_ and _Pass price_ (screenshot 07 shows them): payments are a history, new ones go through _Add payment_. Currency is editable only while the hobby has a single payment. (User-approved 2026-09-25.) **Update 2026-09-26 (user request):** recorded payments can be corrected or deleted — the edit form and the hobby detail list the payments; tapping one opens _Edit payment_ (date, sessions, amount, delete). Cancelling a paid session no longer uses the carry-over switch: the sheet asks "Carry the payment over?" with _Move payment to the next session_ / _Don't carry — deduct from the pass_; unpaid sessions are cancelled directly.
11. **Delete hobby asks for confirmation** in a sheet (the prototype deletes immediately). (User-approved 2026-09-25.)

12. **Local first, Google per hobby** (user decision 2026-09-26, overrides README "Sign in" screen and "On first sign-in create a calendar"): no sign-in screen — the app opens straight into local use. Each hobby has two independent options in the Create/Edit form, off by default: **Add to Google Calendar** and **Back up to Google Drive** (`hobby.google`, schema v3; hobbies from before v3 keep both on). Google sign-in is asked for the first time an option is turned on (right after saving) or from Settings; local-only users are never redirected to Google. Turning the calendar option off removes that hobby's events; turning the backup off removes it from the Drive copy. Local hobbies show "Stored only on this phone" instead of the sync status.

13. **Calendar guests and paid color, per hobby** (user decision 2026-09-26): with the calendar option on, the hobby form offers _Color of paid sessions_ (Google Calendar's 11 event colors with Google's names, default Basil; unpaid stay Graphite, attended Sage) and _Guests_ (emails → event `attendees`, so the sessions appear in their calendars). Events are written with `sendUpdates=none` (no email per session); guests can't modify or invite others. Schema v4. Guest copies are the same events, so updates and deletions propagate (Google: shared properties propagate, `sendUpdates` only controls emails); `colorId` and reminders are private per calendar, so guests see their own color. "Delete all data" deletes shared events one by one before deleting the calendar. **Owner shown to guests** (user request 2026-09-26): an event's organizer is the calendar it lives in (read-only in the API), so guests saw "My Subscriptions" instead of the user. The calendar is named "My Subscriptions · _Google profile name_" (existing calendars are renamed on the next sync) and events with guests add "Organizer: _name_ (_email_)" to the description. Writing into the user's primary calendar would make them the organizer but needs a broader scope — rejected.

14. **Forfeit sessions in Google Calendar** (user decision 2026-09-26, overrides README "Forfeit → Sage"): a session cancelled without carrying the payment over keeps its event but no longer looks attended — the hobby name is crossed out (Unicode combining stroke, titles have no formatting), the status reads "Cancelled · deducted" and the color is Graphite (the only grey in Google's palette; unpaid sessions are told apart by the plain title).

15. **Delete data: everything or only Google** (user decision 2026-09-26): Settings → _Delete data…_ offers _Delete everything_ (phone + calendar + Drive; offline the Google part follows on the next sync) and, when a hobby uses Google, _Delete only from Google_ (calendar incl. guests' copies + Drive backup; the hobbies stay local with their Google options switched off so the next sync doesn't recreate them; needs a connection and a sign-in, otherwise nothing changes). Other devices of the same account are not told and may recreate the calendar/backup on their next sync — accepted as is by the user (2026-09-26).

16. **Payment start date; pay one session** (user request 2026-09-26, overrides README "Assign payment" rule 3): a payment may carry `from` — the date of the first session it covers. Statuses are assigned in one chronological walk: a payment's sessions become available at the first session dated on or after its `from` (payments without `from`, i.e. all older ones, are available from the start); every session that consumes a slot (unmarked, attended, forfeit — not missed/cancelled) takes one available slot if there is one, otherwise it stays unpaid (attended stays attended, decision 1). So a missed session still carries its payment to the next session, and sessions before a payment's `from` are not paid by it. _Remaining_ = paid slots not used by an attended or forfeit session (= paid unmarked sessions + slots no generated session took); it equals the old `paid − attended − forfeit` whenever payments have no `from` and no pending session is left unmarked before a marked one. The generation window also reaches past the latest `from`. _Add payment_ has _First paid session_: a choice of the sessions without a mark and not yet paid (past pending ones included), defaulting to the first one; new payments always store `from`. The Session sheet of an unpaid, not cancelled session offers _Pay for this session_ → _Add payment_ in _One session_ mode starting at that session. `from` is a date: if a one-off move puts two sessions of the hobby on the same day, a payment starting at the later one pays the earlier one first (accepted, rare).

17. **Settings button on Home** (user request 2026-09-26): the gear is an outlined round button like the "+" next to it (the prototype's plain ghost icon looked smaller).

18. **Correct payment from a session; price suggestion** (user request 2026-09-29):
    - A paid (unmarked) session's sheet offers _Correct payment_ → _Edit payment_ for the payment whose slot the session took.
    - Which payment that is (`sessionPayment(hobby, key, now)` → index into `hobby.payments`, or `null` for a session holding no slot — unpaid, missed/cancelled, or attended/forfeit without a slot): slots are used oldest-available first. Payments without `from` are available from the start in array order; payments with `from` become available in `from` order (array order breaks ties). Each consuming session takes its slot from the earliest-available payment that still has one. The statuses are the same as in decision 16, this only names the payment.
    - _Add payment_ suggests the amount = last payment's price per session × the sessions entered (exact when the count equals the last payment's), shown as the field's value and recomputed while the user hasn't typed an amount; without an earlier payment the field starts empty and must be filled. _Edit payment_ always shows the hint that lowering the number makes the last sessions unpaid (it opens from the session sheet and the payment list alike).

19. **Pay for sessions already attended** (user request 2026-10-09, extends decision 16): paying after the fact — e.g. at the end of the week for the sessions of that week — must be possible.
    - `summarize(hobby, now).payable`: the sessions a new payment can start at, chronological — every session that consumes a slot but holds none in the walk of decision 16. That is: unpaid sessions without a mark (future and past pending ones), **and sessions marked `attended` or `forfeit` that no payment covers**. Never `missed`/`cancelled` ones (they consume nothing) and never a session that holds a slot. `sessionPayment` is `null` for each of them.
    - _Add payment_ → _First paid session_ lists `payable` (was: unmarked unpaid only); a marked one is labelled with its status after the date ("Mon, Oct 5, 10:00 · Attended").
    - Default choice (user decision 2026-10-09): the oldest payable session — an attended, unpaid one comes before later unpaid ones — skipping sessions marked `forfeit` (cancelled); those can still be chosen by hand. (Sessions are always generated 12 weeks ahead, so an unmarked payable one always exists.)
    - Nothing else changes: a payment with `from` on an attended, uncovered session gives it a slot in the walk; the session stays **attended**, `sessionPayment` then names that payment, and _Remaining_ does not grow for slots taken by attended/forfeit sessions.

20. **Attended, but not paid — its own look** (user decision 2026-10-09, refines decision 1 and answers the open question "debt: show anything?"): a session marked `attended` that no payment covers (it is in `payable`, decision 19) must not look like a paid-for one. The domain status stays `attended`; only the presentation differs.
    - Hobby detail calendar: solid 1px `neutral-500` border, `neutral-300` text — solid line = it happened, no green = no payment (attended keeps the `paid-line` border, unpaid the dashed one). Legend gains "Attended · unpaid" after "Attended". **Tapping the cell opens _Add payment_ starting at that session** (attended sessions that are paid stay non-interactive).
    - Labels: "Attended · unpaid" in the cell's accessible name, in History and in the All sessions day list.
    - All sessions tab: the day dot and the pill use the existing _unpaid_ style (grey outline) with the "Attended · unpaid" text; no new legend entry there.
    - **Forfeit without a payment** (user decision 2026-10-09): a session cancelled with deduction that no payment covers gets the same unpaid look plus the strike-through of a cancelled one (`neutral-500` border, `neutral-300` text, line-through), labelled "Cancelled · unpaid" in the cell name, History, the All sessions list (unpaid dot) and its Session sheet. The sheet offers _Pay for this session_ above _Restore_. Once a payment covers it, it is the usual forfeit again: paid-line border + line-through, "Cancelled · deducted".
    - Google Calendar: colors are unchanged (attended → Sage, forfeit → Graphite); the text carries the payment — see decision 21.

21. **Paid / unpaid in Google Calendar events of past sessions** (user decision 2026-10-09): colors stay as they are; the event's status text (title suffix and first description line) says whether the session was paid for.
    - `CalendarEventModel.owed: boolean` — `true` exactly for an event whose session is marked `attended` or `forfeit` and holds no paid slot (it is in `summarize().payable`, decision 19); `false` for every other event, including all `paid` / `unpaid` ones (their status already says it). `status` and `lastPaid` are unchanged.
    - Text: attended → "Attended · paid" / "Attended · unpaid"; forfeit → "Cancelled · deducted" (covered, as before) / "Cancelled · unpaid". Paid / unpaid future sessions are unchanged.
    - Existing attended events get the new text on the next sync (one update each, `sendUpdates=none`).

22. **System notifications** (user decision 2026-12-07; replaces "no push notifications" for phones that opt in). Settings → _Notifications_ (shown only when the build has a push server): _Notifications on this phone_ switch (per phone, not backed up), then _Before a session_ (Off / 15 / 30 / 60 min, default 30) and _Ask about attendance_ (default on).
    - Plan (`planNotifications`): every session with no mark whose end is still ahead gets a reminder `beforeMinutes` before its start (only if that time is still ahead) and the attendance question 5 minutes after its end (user decision 2026-12-07, fixed, no setting); next 6 weeks, at most 300, earliest first.
    - Texts: title = hobby name; reminder "Starts at 18:00", with " · not paid" or " · last paid session"; question "Did you go? Tap to mark it.", plus "That was the last paid session — time to renew." for the last paid one. A reminder opens the hobby; the question opens the app, whose open check asks about the session.
    - The app re-uploads the schedule on launch, on every data change, on return to the front and when back online; the server (`worker/`) only delivers. A phone that does not open the app keeps getting notifications for up to 6 weeks; a mark made on another phone reaches this phone's schedule only when it opens.
    - iPhone: iOS 16.4+, app on the Home Screen; in a Safari tab the row says to install the app first.

## Accessibility adjustments (stage 11)

- **Light-mode secondary text.** `neutral-400` / `neutral-500` in all four light schemes measured 4.0:1 / 2.6:1 on `--color-bg` (WCAG AA needs 4.5:1). Darkened to L 0.50 / 0.535 (≥ 4.6:1); dark modes unchanged. Checked by `e2e/a11y.spec.ts` (axe, WCAG 2 A/AA, every screen, light + dark).
- **Neighbouring-month days** in calendars stay dimmed (opacity 0.3, as designed) and are excluded from the contrast check — they repeat the adjacent month.

## Visual defects to fix during implementation

| Screen                      | Defect                                                                    | Fix                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `19-sync-states` (reauth)   | Ghost "Sign in" wraps to two lines                                        | `white-space: nowrap`, button shrinks the status text instead (ellipsis)                                           |
| `20-settings-account`       | "Delete all data" wraps and sits under the home indicator                 | `nowrap`; bottom padding `max(34px, env(safe-area-inset-bottom) + 16px)`                                           |
| `01-home`, `19` (Home)      | Schedule line breaks inside "(90 min)" because the tag narrows the column | Keep each "Day HH:MM (N min)" group unbreakable (`nowrap` per group, wrap between groups)                          |
| `15-sign-in-states` (error) | A "Synced" toast appears on the sign-in error state and covers the button | Prototype artifact: no sync toasts before sign-in; toasts must never cover a pinned primary button (lift above it) |
| Hobby detail legend         | "Cancelled" wraps alone to a second line                                  | Acceptable; allow wrap with consistent 12px row gap                                                                |

## Open questions (non-blocking)

- After "move all following" / schedule edits, marks and moves on old-weekday keys from the edit date on become orphaned: ignored by `summarize`, but still counted as non-attended marks when sizing the generation window (same as the prototype). Clean up later if it matters.

- Session attended while unpaid (debt): show anything on the card? Default: no, as in the prototype.
