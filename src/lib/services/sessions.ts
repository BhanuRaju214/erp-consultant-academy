import { and, asc, eq, gt, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { sessionBookings, sessionSlots, users, type SessionBooking, type SessionSlot } from "@/lib/db/schema";
import type { EmailMessage, EmailResult } from "@/lib/email";
import { BRAND } from "@/lib/brand";

/**
 * Trainer sessions: one-to-one office hours.
 *
 * A trainer posts free times on ONE day per week (Monday–Sunday, IST). Trainees who
 * bought the course book one slot per week and say what they need help with; the
 * session runs in the portal's own video room (/sessions/<booking id>).
 */

export const IST_TIME_ZONE = "Asia/Kolkata";
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export const SLOT_LENGTHS = [15, 30, 45, 60] as const;
/** Bookings close this long before a session starts. */
export const BOOKING_CUTOFF_MINUTES = 15;
/** Trainees can cancel until this long before a session starts. */
export const CANCEL_CUTOFF_MINUTES = 60;
/** The video room opens this long before the start and closes this long after the end. */
export const ROOM_OPENS_MINUTES = 10;
export const ROOM_CLOSES_MINUTES = 15;
/** The reminder email goes out this long before the start. */
export const REMINDER_MINUTES = 60;

/* ------------------------------------------------------------------ */
/* IST calendar helpers                                                */
/* ------------------------------------------------------------------ */

/** The IST calendar date of an instant, YYYY-MM-DD. */
export function istDate(t: Date): string {
  return new Date(t.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** The instant of an IST wall-clock time: date YYYY-MM-DD, time HH:MM. */
export function istInstant(date: string, time: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!, h!, mi!) - IST_OFFSET_MS);
}

/** Monday (IST) of the week containing t, YYYY-MM-DD. */
export function weekStartOf(t: Date): string {
  const ist = new Date(t.getTime() + IST_OFFSET_MS);
  const sinceMonday = (ist.getUTCDay() + 6) % 7;
  return new Date(ist.getTime() - sinceMonday * DAY_MS).toISOString().slice(0, 10);
}

/** The instants a week (by its Monday, YYYY-MM-DD) starts and ends. */
export function weekRange(weekStart: string): { from: Date; to: Date } {
  const from = istInstant(weekStart, "00:00");
  return { from, to: new Date(from.getTime() + 7 * DAY_MS) };
}

/** The Monday a number of weeks after another Monday. */
export function addWeeks(weekStart: string, weeks: number): string {
  return istDate(new Date(istInstant(weekStart, "12:00").getTime() + weeks * 7 * DAY_MS));
}

export function formatIst(t: Date, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-IN", { timeZone: IST_TIME_ZONE, ...opts }).format(t);
}

/** "Wed, 26 Nov" */
export const formatDay = (t: Date) => formatIst(t, { weekday: "short", day: "numeric", month: "short" });
/** "4:30 pm" */
export const formatTime = (t: Date) => formatIst(t, { hour: "numeric", minute: "2-digit", hour12: true });
/** "Wed, 26 Nov, 4:30 pm – 5:00 pm IST" */
export const formatSlot = (s: { startsAt: Date; endsAt: Date }) => `${formatDay(s.startsAt)}, ${formatTime(s.startsAt)} – ${formatTime(s.endsAt)} IST`;

/** "24 Nov – 30 Nov" */
export function formatWeek(weekStart: string): string {
  const { from, to } = weekRange(weekStart);
  const f = (t: Date) => formatIst(t, { day: "numeric", month: "short" });
  return `${f(from)} – ${f(new Date(to.getTime() - DAY_MS))}`;
}

/* ------------------------------------------------------------------ */
/* Trainer: posting the week's free times                              */
/* ------------------------------------------------------------------ */

export type Result<T = void> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Splits a free period on one IST day into back-to-back slots, e.g. 16:00–18:00 in
 * 30-minute slots → 4 slots. The day must be in this or next week and the trainer's
 * other slots that week must be on the same day (one session day per week).
 */
export async function postSlots(
  db: Db,
  input: { trainerId: string; date: string; from: string; to: string; lengthMinutes: number },
  now = new Date(),
): Promise<Result<SessionSlot[]>> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !/^\d{2}:\d{2}$/.test(input.from) || !/^\d{2}:\d{2}$/.test(input.to)) {
    return { ok: false, error: "Choose a date and a start and end time." };
  }
  if (!(SLOT_LENGTHS as readonly number[]).includes(input.lengthMinutes)) return { ok: false, error: "Choose a session length." };
  const start = istInstant(input.date, input.from);
  const end = istInstant(input.date, input.to);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || istDate(start) !== input.date) return { ok: false, error: "That date is not valid." };
  if (end <= start) return { ok: false, error: "The end time must be after the start time." };
  const len = input.lengthMinutes * MINUTE_MS;
  const count = Math.floor((end.getTime() - start.getTime()) / len);
  if (count < 1) return { ok: false, error: `The period is shorter than one ${input.lengthMinutes}-minute session.` };
  if (count > 24) return { ok: false, error: "That is more than 24 sessions; post a shorter period." };

  const week = weekStartOf(start);
  const thisWeek = weekStartOf(now);
  if (week !== thisWeek && week !== addWeeks(thisWeek, 1)) return { ok: false, error: "You can post times for this week or next week." };

  const slots = Array.from({ length: count }, (_, i) => ({
    trainerId: input.trainerId,
    startsAt: new Date(start.getTime() + i * len),
    endsAt: new Date(start.getTime() + (i + 1) * len),
  })).filter((s) => s.startsAt > now);
  if (!slots.length) return { ok: false, error: "Those times have already passed." };

  return db.transaction(async (tx) => {
    // Serialise posting per trainer so two tabs cannot post two different days.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`session-slots:${input.trainerId}`}))`);
    const existing = await weekSlotsOf(tx as unknown as Db, input.trainerId, week);
    const otherDay = existing.find((e) => countsAsSessionDay(e, now) && istDate(e.startsAt) !== input.date);
    if (otherDay) {
      return { ok: false as const, error: `You already posted times on ${formatDay(otherDay.startsAt)} for this week. Sessions are held on one day per week: add times to that day, or remove them first.` };
    }
    const clash = slots.find((s) => existing.some((e) => s.startsAt < e.endsAt && e.startsAt < s.endsAt));
    if (clash) return { ok: false as const, error: `${formatTime(clash.startsAt)} overlaps a time you already posted.` };
    const created = await tx
      .insert(sessionSlots)
      .values(slots)
      // Only a withdrawn slot can sit at the same start time (open ones are caught as overlaps above): reuse it.
      .onConflictDoUpdate({ target: [sessionSlots.trainerId, sessionSlots.startsAt], set: { endsAt: sql`excluded.ends_at`, cancelledAt: null } })
      .returning();
    return { ok: true as const, value: created };
  });
}

/** A trainer's current (not withdrawn) slots in a week, with whether each is booked. */
async function weekSlotsOf(db: Db, trainerId: string, weekStart: string, exceptSlotId?: string) {
  const { from, to } = weekRange(weekStart);
  const rows = await db
    .select({
      id: sessionSlots.id,
      startsAt: sessionSlots.startsAt,
      endsAt: sessionSlots.endsAt,
      // Table-qualified on purpose: in a one-table query the column would otherwise resolve to b.id.
      booked: sql<boolean>`exists (select 1 from ${sessionBookings} b where b.slot_id = ${sessionSlots}.id and b.status = 'booked')`,
    })
    .from(sessionSlots)
    .where(and(eq(sessionSlots.trainerId, trainerId), isNull(sessionSlots.cancelledAt), gte(sessionSlots.startsAt, from), lt(sessionSlots.startsAt, to)));
  return rows.filter((r) => r.id !== exceptSlotId).map((r) => ({ ...r, booked: Boolean(r.booked) }));
}

/**
 * Whether a slot fixes the week's session day: an upcoming time, or one somebody booked.
 * A past time nobody booked doesn't, so the trainer can still offer another day that week.
 */
function countsAsSessionDay(slot: { endsAt: Date; booked: boolean }, now: Date): boolean {
  return slot.booked || slot.endsAt > now;
}

/** The day a trainer's sessions are on in a week (see countsAsSessionDay), if any. */
export async function sessionDayOf(db: Db, trainerId: string, weekStart: string, now = new Date()): Promise<Date | null> {
  const slots = (await weekSlotsOf(db, trainerId, weekStart)).filter((s) => countsAsSessionDay(s, now));
  slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  return slots[0]?.startsAt ?? null;
}

/** Moves an open (unbooked) time to a new start time and length on the same day. */
export async function updateSlot(
  db: Db,
  input: { slotId: string; trainerId: string; isAdmin?: boolean; from: string; lengthMinutes: number },
  now = new Date(),
): Promise<Result<SessionSlot>> {
  if (!/^\d{2}:\d{2}$/.test(input.from)) return { ok: false, error: "Choose a start time." };
  if (!(SLOT_LENGTHS as readonly number[]).includes(input.lengthMinutes)) return { ok: false, error: "Choose a session length." };
  const slot = await db.query.sessionSlots.findFirst({ where: eq(sessionSlots.id, input.slotId) });
  if (!slot || slot.cancelledAt || (slot.trainerId !== input.trainerId && !input.isAdmin)) return { ok: false, error: "Slot not found." };
  const start = istInstant(istDate(slot.startsAt), input.from);
  const end = new Date(start.getTime() + input.lengthMinutes * MINUTE_MS);
  if (start <= now) return { ok: false, error: "Choose a time that hasn't passed yet." };
  if (istDate(new Date(end.getTime() - 1)) !== istDate(start)) return { ok: false, error: "The session must end on the same day." };

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`session-slots:${slot.trainerId}`}))`);
    const booked = await tx.query.sessionBookings.findFirst({ where: and(eq(sessionBookings.slotId, slot.id), eq(sessionBookings.status, "booked")) });
    if (booked) return { ok: false as const, error: "This time is booked, so it can't be changed. Cancel it instead (the trainee is emailed)." };
    const others = await weekSlotsOf(tx as unknown as Db, slot.trainerId, weekStartOf(slot.startsAt), slot.id);
    const clash = others.find((e) => start < e.endsAt && e.startsAt < end);
    if (clash) return { ok: false as const, error: `That overlaps your ${formatTime(clash.startsAt)} session.` };
    // A withdrawn slot already at the new start time would break the per-trainer unique start: clear it.
    await tx
      .delete(sessionSlots)
      .where(and(eq(sessionSlots.trainerId, slot.trainerId), eq(sessionSlots.startsAt, start), ne(sessionSlots.id, slot.id), sql`${sessionSlots.cancelledAt} is not null`, sql`not exists (select 1 from ${sessionBookings} b where b.slot_id = ${sessionSlots}.id)`));
    const taken = await tx.query.sessionSlots.findFirst({ where: and(eq(sessionSlots.trainerId, slot.trainerId), eq(sessionSlots.startsAt, start), ne(sessionSlots.id, slot.id)) });
    if (taken) return { ok: false as const, error: "Choose a different start time." };
    const [updated] = await tx.update(sessionSlots).set({ startsAt: start, endsAt: end }).where(eq(sessionSlots.id, slot.id)).returning();
    return { ok: true as const, value: updated! };
  });
}

/** Removes every open (unbooked) time a trainer posted in a week. Booked sessions stay. */
export async function removeOpenSlots(db: Db, input: { trainerId: string; weekStart: string }): Promise<number> {
  let removed = 0;
  for (const s of await weekSlotsOf(db, input.trainerId, input.weekStart)) {
    if (s.booked) continue;
    const res = await removeSlot(db, { slotId: s.id, trainerId: input.trainerId });
    if (res.ok) removed++;
  }
  return removed;
}

export interface SessionNotice {
  booking: SessionBooking;
  slot: SessionSlot;
  trainee: { name: string; email: string };
  trainer: { name: string; email: string };
}

/**
 * Removes a slot. An unbooked slot is deleted; a booked one is kept as cancelled and
 * its booking cancelled, and the trainee is returned so they can be emailed.
 */
export async function removeSlot(db: Db, input: { slotId: string; trainerId: string; isAdmin?: boolean }): Promise<Result<SessionNotice | null>> {
  const slot = await db.query.sessionSlots.findFirst({ where: eq(sessionSlots.id, input.slotId) });
  if (!slot || (slot.trainerId !== input.trainerId && !input.isAdmin)) return { ok: false, error: "Slot not found." };
  if (slot.cancelledAt) return { ok: true, value: null };
  return db.transaction(async (tx) => {
    const active = await tx.query.sessionBookings.findFirst({ where: and(eq(sessionBookings.slotId, slot.id), eq(sessionBookings.status, "booked")) });
    if (active && slot.startsAt <= new Date()) return { ok: false as const, error: "This session has already started, so it can't be cancelled." };
    const [booking] = await tx
      .update(sessionBookings)
      .set({ status: "cancelled", cancelledAt: new Date() })
      .where(and(eq(sessionBookings.slotId, slot.id), eq(sessionBookings.status, "booked")))
      .returning();
    const everBooked = booking ?? (await tx.query.sessionBookings.findFirst({ where: eq(sessionBookings.slotId, slot.id) }));
    if (everBooked) await tx.update(sessionSlots).set({ cancelledAt: new Date() }).where(eq(sessionSlots.id, slot.id));
    else await tx.delete(sessionSlots).where(eq(sessionSlots.id, slot.id));
    if (!booking) return { ok: true as const, value: null };
    return { ok: true as const, value: await noticeFor(tx as unknown as Db, booking, slot) };
  });
}

/* ------------------------------------------------------------------ */
/* Trainee: booking and cancelling                                     */
/* ------------------------------------------------------------------ */

export async function bookSlot(db: Db, input: { slotId: string; userId: string; question: string }, now = new Date()): Promise<Result<SessionNotice>> {
  const question = input.question.trim();
  if (question.length < 10) return { ok: false, error: "Tell the trainer what you need help with (at least 10 characters)." };
  if (question.length > 1000) return { ok: false, error: "Keep it under 1,000 characters." };
  const slot = await db.query.sessionSlots.findFirst({ where: eq(sessionSlots.id, input.slotId) });
  if (!slot || slot.cancelledAt) return { ok: false, error: "This time is no longer available." };
  if (slot.trainerId === input.userId) return { ok: false, error: "You cannot book your own session." };
  if (slot.startsAt.getTime() - now.getTime() < BOOKING_CUTOFF_MINUTES * MINUTE_MS) {
    return { ok: false, error: `Bookings close ${BOOKING_CUTOFF_MINUTES} minutes before the session starts.` };
  }
  const weekStart = weekStartOf(slot.startsAt);
  // The partial unique indexes reject a second active booking of this slot or this week.
  const [booking] = await db
    .insert(sessionBookings)
    .values({ slotId: slot.id, userId: input.userId, weekStart, question })
    .onConflictDoNothing()
    .returning();
  if (!booking) {
    const mine = await db.query.sessionBookings.findFirst({
      where: and(eq(sessionBookings.userId, input.userId), eq(sessionBookings.weekStart, weekStart), eq(sessionBookings.status, "booked")),
    });
    return {
      ok: false,
      error: mine ? "You already have a session booked this week. Cancel it first to choose another time." : "Someone has just booked this time. Choose another one.",
    };
  }
  return { ok: true, value: await noticeFor(db, booking, slot) };
}

/** Trainee cancels their own booking (until the cutoff); the slot opens for others again. */
export async function cancelBooking(db: Db, input: { bookingId: string; userId: string }, now = new Date()): Promise<Result<SessionNotice>> {
  const booking = await db.query.sessionBookings.findFirst({ where: eq(sessionBookings.id, input.bookingId) });
  if (!booking || booking.userId !== input.userId || booking.status !== "booked") return { ok: false, error: "Booking not found." };
  const slot = (await db.query.sessionSlots.findFirst({ where: eq(sessionSlots.id, booking.slotId) }))!;
  if (slot.startsAt.getTime() - now.getTime() < CANCEL_CUTOFF_MINUTES * MINUTE_MS) {
    return { ok: false, error: `Sessions can be cancelled until ${CANCEL_CUTOFF_MINUTES} minutes before they start.` };
  }
  const [cancelled] = await db
    .update(sessionBookings)
    .set({ status: "cancelled", cancelledAt: now })
    .where(and(eq(sessionBookings.id, booking.id), eq(sessionBookings.status, "booked")))
    .returning();
  if (!cancelled) return { ok: false, error: "Booking not found." };
  return { ok: true, value: await noticeFor(db, cancelled, slot) };
}

async function noticeFor(db: Db, booking: SessionBooking, slot: SessionSlot): Promise<SessionNotice> {
  const people = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, [booking.userId, slot.trainerId]));
  const pick = (id: string) => {
    const u = people.find((p) => p.id === id);
    return { name: u?.name ?? "", email: u?.email ?? "" };
  };
  return { booking, slot, trainee: pick(booking.userId), trainer: pick(slot.trainerId) };
}

/* ------------------------------------------------------------------ */
/* Listings                                                            */
/* ------------------------------------------------------------------ */

export interface OpenSlot {
  id: string;
  startsAt: Date;
  endsAt: Date;
  booked: boolean;
}

export interface TrainerDay {
  trainerId: string;
  trainerName: string;
  slots: OpenSlot[];
}

/** Every trainer's posted times in a week (upcoming only), with which are taken. */
export async function listWeekSlots(db: Db, weekStart: string, now = new Date()): Promise<TrainerDay[]> {
  const { from, to } = weekRange(weekStart);
  const rows = await db
    .select({
      id: sessionSlots.id,
      startsAt: sessionSlots.startsAt,
      endsAt: sessionSlots.endsAt,
      trainerId: sessionSlots.trainerId,
      trainerName: users.name,
      booked: sql<boolean>`exists (select 1 from ${sessionBookings} b where b.slot_id = ${sessionSlots}.id and b.status = 'booked')`,
    })
    .from(sessionSlots)
    .innerJoin(users, eq(users.id, sessionSlots.trainerId))
    .where(and(isNull(sessionSlots.cancelledAt), gte(sessionSlots.startsAt, from), lt(sessionSlots.startsAt, to), gt(sessionSlots.startsAt, now)))
    .orderBy(asc(users.name), asc(sessionSlots.startsAt));
  const days = new Map<string, TrainerDay>();
  for (const r of rows) {
    const day = days.get(r.trainerId) ?? { trainerId: r.trainerId, trainerName: r.trainerName, slots: [] };
    day.slots.push({ id: r.id, startsAt: r.startsAt, endsAt: r.endsAt, booked: Boolean(r.booked) });
    days.set(r.trainerId, day);
  }
  return [...days.values()];
}

export interface BookingView {
  id: string;
  weekStart: string;
  question: string;
  startsAt: Date;
  endsAt: Date;
  trainerName: string;
}

/** A trainee's active bookings that have not finished yet. */
export async function listMyBookings(db: Db, userId: string, now = new Date()): Promise<BookingView[]> {
  return db
    .select({
      id: sessionBookings.id,
      weekStart: sessionBookings.weekStart,
      question: sessionBookings.question,
      startsAt: sessionSlots.startsAt,
      endsAt: sessionSlots.endsAt,
      trainerName: users.name,
    })
    .from(sessionBookings)
    .innerJoin(sessionSlots, eq(sessionSlots.id, sessionBookings.slotId))
    .innerJoin(users, eq(users.id, sessionSlots.trainerId))
    .where(and(eq(sessionBookings.userId, userId), eq(sessionBookings.status, "booked"), gt(sessionSlots.endsAt, now)))
    .orderBy(asc(sessionSlots.startsAt));
}

export interface TrainerSlotView {
  id: string;
  startsAt: Date;
  endsAt: Date;
  booking: { id: string; question: string; traineeName: string; traineeEmail: string } | null;
}

/** A trainer's own slots in a week, with the booking on each. */
export async function listTrainerSlots(db: Db, trainerId: string, weekStart: string): Promise<TrainerSlotView[]> {
  const { from, to } = weekRange(weekStart);
  const rows = await db
    .select({
      id: sessionSlots.id,
      startsAt: sessionSlots.startsAt,
      endsAt: sessionSlots.endsAt,
      bookingId: sessionBookings.id,
      question: sessionBookings.question,
      traineeName: users.name,
      traineeEmail: users.email,
    })
    .from(sessionSlots)
    .leftJoin(sessionBookings, and(eq(sessionBookings.slotId, sessionSlots.id), eq(sessionBookings.status, "booked")))
    .leftJoin(users, eq(users.id, sessionBookings.userId))
    .where(and(eq(sessionSlots.trainerId, trainerId), isNull(sessionSlots.cancelledAt), gte(sessionSlots.startsAt, from), lt(sessionSlots.startsAt, to)))
    .orderBy(asc(sessionSlots.startsAt));
  return rows.map((r) => ({
    id: r.id,
    startsAt: r.startsAt,
    endsAt: r.endsAt,
    booking: r.bookingId ? { id: r.bookingId, question: r.question ?? "", traineeName: r.traineeName ?? "", traineeEmail: r.traineeEmail ?? "" } : null,
  }));
}

/* ------------------------------------------------------------------ */
/* The video room                                                      */
/* ------------------------------------------------------------------ */

export interface RoomAccess {
  bookingId: string;
  role: "trainer" | "trainee";
  selfName: string;
  peerName: string;
  question: string;
  startsAt: Date;
  endsAt: Date;
  opensAt: Date;
  closesAt: Date;
}

/** Who may enter a session's room: only its trainee and its trainer, and only while it is booked. */
export async function getRoomAccess(db: Db, bookingId: string, userId: string): Promise<RoomAccess | null> {
  const [row] = await db
    .select({
      id: sessionBookings.id,
      status: sessionBookings.status,
      question: sessionBookings.question,
      traineeId: sessionBookings.userId,
      trainerId: sessionSlots.trainerId,
      startsAt: sessionSlots.startsAt,
      endsAt: sessionSlots.endsAt,
      slotCancelled: sessionSlots.cancelledAt,
    })
    .from(sessionBookings)
    .innerJoin(sessionSlots, eq(sessionSlots.id, sessionBookings.slotId))
    .where(eq(sessionBookings.id, bookingId))
    .limit(1);
  if (!row || row.status !== "booked" || row.slotCancelled) return null;
  if (userId !== row.traineeId && userId !== row.trainerId) return null;
  const names = await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [row.traineeId, row.trainerId]));
  const name = (id: string) => names.find((n) => n.id === id)?.name ?? "";
  const role = userId === row.trainerId ? "trainer" : "trainee";
  return {
    bookingId: row.id,
    role,
    selfName: name(userId),
    peerName: name(role === "trainer" ? row.traineeId : row.trainerId),
    question: row.question,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    opensAt: new Date(row.startsAt.getTime() - ROOM_OPENS_MINUTES * MINUTE_MS),
    closesAt: new Date(row.endsAt.getTime() + ROOM_CLOSES_MINUTES * MINUTE_MS),
  };
}

export function roomIsOpen(access: Pick<RoomAccess, "opensAt" | "closesAt">, now = new Date()): boolean {
  return now >= access.opensAt && now < access.closesAt;
}

/* ------------------------------------------------------------------ */
/* Emails                                                              */
/* ------------------------------------------------------------------ */

const roomUrl = (baseUrl: string, bookingId: string) => `${baseUrl}/sessions/${bookingId}`;

export function bookedEmails(n: SessionNotice, baseUrl: string): EmailMessage[] {
  const when = formatSlot(n.slot);
  const link = roomUrl(baseUrl, n.booking.id);
  return [
    {
      to: n.trainee.email,
      subject: `Session booked with ${n.trainer.name}: ${when}`,
      text: `Hi ${n.trainee.name},\n\nYour one-to-one session with ${n.trainer.name} is booked for ${when}.\n\nYou asked about:\n${n.booking.question}\n\nJoin from the portal at the session time (the room opens ${ROOM_OPENS_MINUTES} minutes before):\n${link}\n\nCan't make it? Cancel up to ${CANCEL_CUTOFF_MINUTES} minutes before so another trainee can take the time: ${baseUrl}/sessions\n\n${BRAND.productName}`,
    },
    {
      to: n.trainer.email,
      subject: `New session booking: ${n.trainee.name}, ${when}`,
      text: `Hi ${n.trainer.name},\n\n${n.trainee.name} booked your session on ${when}.\n\nWhat they need help with:\n${n.booking.question}\n\nJoin the session here:\n${link}\n\n${BRAND.productName}`,
    },
  ];
}

export function cancelledEmail(n: SessionNotice, baseUrl: string, by: "trainee" | "trainer"): EmailMessage {
  const when = formatSlot(n.slot);
  return by === "trainee"
    ? {
        to: n.trainer.email,
        subject: `Session cancelled: ${n.trainee.name}, ${when}`,
        text: `Hi ${n.trainer.name},\n\n${n.trainee.name} cancelled their session on ${when}. The time is open for other trainees again.\n\n${BRAND.productName}`,
      }
    : {
        to: n.trainee.email,
        subject: `Your session on ${when} was cancelled`,
        text: `Hi ${n.trainee.name},\n\n${n.trainer.name} had to cancel your session on ${when}. Sorry about that. You can book another time here:\n${baseUrl}/sessions\n\n${BRAND.productName}`,
      };
}

/** Emails both people about sessions starting within the next hour (once per booking). */
export async function sendSessionReminders(
  db: Db,
  opts: { baseUrl: string; send: (msg: EmailMessage) => Promise<EmailResult>; now?: Date },
): Promise<{ sent: number }> {
  const now = opts.now ?? new Date();
  const due = await db
    .select({ booking: sessionBookings, slot: sessionSlots })
    .from(sessionBookings)
    .innerJoin(sessionSlots, eq(sessionSlots.id, sessionBookings.slotId))
    .where(
      and(
        eq(sessionBookings.status, "booked"),
        isNull(sessionBookings.reminderSentAt),
        isNull(sessionSlots.cancelledAt),
        gt(sessionSlots.startsAt, now),
        lt(sessionSlots.startsAt, new Date(now.getTime() + REMINDER_MINUTES * MINUTE_MS)),
      ),
    );
  let sent = 0;
  for (const { booking, slot } of due) {
    // Claim first so a restart or a second tick never sends twice.
    const [claimed] = await db
      .update(sessionBookings)
      .set({ reminderSentAt: now })
      .where(and(eq(sessionBookings.id, booking.id), isNull(sessionBookings.reminderSentAt)))
      .returning();
    if (!claimed) continue;
    const n = await noticeFor(db, claimed, slot);
    const when = formatSlot(slot);
    const link = roomUrl(opts.baseUrl, booking.id);
    for (const [to, name, other] of [
      [n.trainee.email, n.trainee.name, n.trainer.name],
      [n.trainer.email, n.trainer.name, n.trainee.name],
    ] as const) {
      const res = await opts.send({
        to,
        subject: `Starting soon: your session with ${other} at ${formatTime(slot.startsAt)} IST`,
        text: `Hi ${name},\n\nReminder: your one-to-one session with ${other} is on ${when}.\n\nJoin here (the room opens ${ROOM_OPENS_MINUTES} minutes before): ${link}\n\nIt works in Chrome, Edge, Firefox, Safari and Brave, on a computer or phone. Allow your camera and microphone when asked.\n\n${BRAND.productName}`,
      });
      if (res.ok) sent++;
    }
  }
  return { sent };
}

