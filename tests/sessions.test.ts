/**
 * Trainer sessions: weekly one-day office hours, one-to-one bookings, one booking per
 * trainee per week, cancellations, reminders and room access. In-memory PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createDb, type DbHandle } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { registerUser } from "@/lib/services/users";
import {
  addWeeks,
  bookSlot,
  bookedEmails,
  cancelBooking,
  formatSlot,
  getRoomAccess,
  istInstant,
  listMyBookings,
  listTrainerSlots,
  listWeekSlots,
  postSlots,
  removeSlot,
  roomIsOpen,
  sendSessionReminders,
  weekStartOf,
} from "@/lib/services/sessions";
import { turnCredentials } from "@/lib/sessions/ice";

let h: DbHandle;
let trainerId: string;
let otherTrainerId: string;
let ann: string;
let bob: string;

// Monday 23 Nov 2026, 09:00 IST.
const now = istInstant("2026-11-23", "09:00");
const WEEK = "2026-11-23";

async function person(name: string, email: string, role: "student" | "trainer" = "student") {
  const reg = await registerUser(h.db, { name, email, password: "SessionsTest2026" });
  if (!reg.ok) throw new Error(reg.error);
  if (role !== "student") await h.db.update(users).set({ role }).where(eq(users.id, reg.value.id));
  return reg.value.id;
}

beforeAll(async () => {
  h = await createDb({ dataDir: "memory://", url: "" });
  await h.migrate();
  trainerId = await person("Tara Trainer", "tara@example.test", "trainer");
  otherTrainerId = await person("Omar Trainer", "omar@example.test", "trainer");
  ann = await person("Ann Trainee", "ann@example.test");
  bob = await person("Bob Trainee", "bob@example.test");
});

afterAll(async () => {
  await h?.close();
});

describe("IST week helpers", () => {
  it("finds the Monday of the week in IST", () => {
    expect(weekStartOf(now)).toBe(WEEK);
    // Sunday 23:30 IST still belongs to the week that started on Monday.
    expect(weekStartOf(istInstant("2026-11-29", "23:30"))).toBe(WEEK);
    expect(weekStartOf(istInstant("2026-11-30", "00:10"))).toBe("2026-11-30");
    expect(addWeeks(WEEK, 1)).toBe("2026-11-30");
    expect(formatSlot({ startsAt: istInstant("2026-11-25", "16:00"), endsAt: istInstant("2026-11-25", "16:30") })).toMatch(/Wed.*25 Nov.*4:00.*pm.*4:30.*pm IST/i);
  });
});

describe("trainer posting", () => {
  it("splits a free period into sessions and keeps the trainer to one day per week", async () => {
    const res = await postSlots(h.db, { trainerId, date: "2026-11-25", from: "16:00", to: "18:00", lengthMinutes: 30 }, now);
    if (!res.ok) throw new Error(res.error);
    expect(res.value).toHaveLength(4);

    // More times on the same day are fine; another day that week is not.
    expect((await postSlots(h.db, { trainerId, date: "2026-11-25", from: "18:00", to: "19:00", lengthMinutes: 60 }, now)).ok).toBe(true);
    const otherDay = await postSlots(h.db, { trainerId, date: "2026-11-26", from: "10:00", to: "11:00", lengthMinutes: 30 }, now);
    expect(otherDay.ok).toBe(false);
    if (!otherDay.ok) expect(otherDay.error).toContain("one day per week");

    // Overlaps, past times and weeks too far ahead are refused.
    expect((await postSlots(h.db, { trainerId, date: "2026-11-25", from: "17:15", to: "17:45", lengthMinutes: 30 }, now)).ok).toBe(false);
    expect((await postSlots(h.db, { trainerId, date: "2026-11-23", from: "07:00", to: "08:00", lengthMinutes: 30 }, now)).ok).toBe(false);
    expect((await postSlots(h.db, { trainerId, date: "2026-12-08", from: "10:00", to: "11:00", lengthMinutes: 30 }, now)).ok).toBe(false);
    // Next week is a new week: a different day is allowed.
    expect((await postSlots(h.db, { trainerId, date: "2026-12-01", from: "10:00", to: "11:00", lengthMinutes: 30 }, now)).ok).toBe(true);
  });
});

describe("booking", () => {
  it("books one-to-one, once per week, and reopens a slot when cancelled", async () => {
    const [day] = await listWeekSlots(h.db, WEEK, now);
    expect(day?.trainerName).toBe("Tara Trainer");
    const [first, second] = day!.slots;

    expect((await bookSlot(h.db, { slotId: first!.id, userId: ann, question: "short" }, now)).ok).toBe(false);
    const booked = await bookSlot(h.db, { slotId: first!.id, userId: ann, question: "How do I set up landed costs in Odoo?" }, now);
    if (!booked.ok) throw new Error(booked.error);
    expect(booked.value.trainer.email).toBe("tara@example.test");

    // The slot is taken, and Ann cannot book a second session this week.
    const taken = await bookSlot(h.db, { slotId: first!.id, userId: bob, question: "Inventory valuation question" }, now);
    expect(taken.ok).toBe(false);
    if (!taken.ok) expect(taken.error).toContain("just booked");
    const twice = await bookSlot(h.db, { slotId: second!.id, userId: ann, question: "Another question for this week" }, now);
    expect(twice.ok).toBe(false);
    if (!twice.ok) expect(twice.error).toContain("already have a session");
    expect((await listWeekSlots(h.db, WEEK, now))[0]!.slots[0]!.booked).toBe(true);

    // Next week is a separate allowance.
    const nextWeek = await listWeekSlots(h.db, addWeeks(WEEK, 1), now);
    expect((await bookSlot(h.db, { slotId: nextWeek[0]!.slots[0]!.id, userId: ann, question: "Follow-up on landed costs" }, now)).ok).toBe(true);

    // Ann cancels this week's session: the slot opens for Bob.
    const mine = await listMyBookings(h.db, ann, now);
    expect(mine).toHaveLength(2);
    const cancelled = await cancelBooking(h.db, { bookingId: booked.value.booking.id, userId: ann }, now);
    expect(cancelled.ok).toBe(true);
    expect((await bookSlot(h.db, { slotId: first!.id, userId: bob, question: "Inventory valuation question" }, now)).ok).toBe(true);
  });

  it("closes bookings and cancellations near the start, and refuses own slots", async () => {
    const res = await postSlots(h.db, { trainerId: otherTrainerId, date: "2026-11-23", from: "09:30", to: "10:30", lengthMinutes: 30 }, now);
    if (!res.ok) throw new Error(res.error);
    const [soon, later] = res.value;
    // 09:30 starts in 30 minutes: still bookable (cutoff 15), but too late to cancel (cutoff 60).
    expect((await bookSlot(h.db, { slotId: soon!.id, userId: otherTrainerId, question: "Booking my own session" }, now)).ok).toBe(false);
    const late = await bookSlot(h.db, { slotId: later!.id, userId: bob, question: "Question near the start" }, istInstant("2026-11-23", "09:50"));
    expect(late.ok).toBe(false);
    const ok = await bookSlot(h.db, { slotId: soon!.id, userId: (await person("Cara Trainee", "cara@example.test")), question: "Question about purchase flows" }, now);
    if (!ok.ok) throw new Error(ok.error);
    const tooLate = await cancelBooking(h.db, { bookingId: ok.value.booking.id, userId: ok.value.booking.userId }, now);
    expect(tooLate.ok).toBe(false);
    if (!tooLate.ok) expect(tooLate.error).toContain("60 minutes");
  });

  it("lets the trainer withdraw a booked slot and tells the trainee", async () => {
    const slots = await listTrainerSlots(h.db, trainerId, WEEK);
    const bookedSlot = slots.find((s) => s.booking)!;
    expect(bookedSlot.booking?.traineeName).toBe("Bob Trainee");
    const free = slots.find((s) => !s.booking)!;
    expect((await removeSlot(h.db, { slotId: free.id, trainerId: otherTrainerId })).ok).toBe(false); // not theirs
    const removedFree = await removeSlot(h.db, { slotId: free.id, trainerId });
    expect(removedFree.ok && removedFree.value).toBe(null);
    const removed = await removeSlot(h.db, { slotId: bookedSlot.id, trainerId });
    if (!removed.ok) throw new Error(removed.error);
    expect(removed.value?.trainee.email).toBe("bob@example.test");
    expect((await listTrainerSlots(h.db, trainerId, WEEK)).some((s) => s.id === bookedSlot.id || s.id === free.id)).toBe(false);
    expect(await listMyBookings(h.db, bob, now)).toHaveLength(0);
  });
});

describe("room and reminders", () => {
  it("admits only the trainee and trainer, inside the time window", async () => {
    const [booking] = await listMyBookings(h.db, ann, now);
    expect(booking).toBeTruthy();
    const asAnn = await getRoomAccess(h.db, booking!.id, ann);
    expect(asAnn?.role).toBe("trainee");
    expect(asAnn?.peerName).toBe("Tara Trainer");
    expect((await getRoomAccess(h.db, booking!.id, trainerId))?.role).toBe("trainer");
    expect(await getRoomAccess(h.db, booking!.id, bob)).toBeNull();
    expect(roomIsOpen(asAnn!, now)).toBe(false);
    expect(roomIsOpen(asAnn!, new Date(asAnn!.startsAt.getTime() - 5 * 60_000))).toBe(true);
    expect(roomIsOpen(asAnn!, new Date(asAnn!.endsAt.getTime() + 20 * 60_000))).toBe(false);
  });

  it("emails both people once, about an hour before", async () => {
    const [booking] = await listMyBookings(h.db, ann, now);
    const sent: { to: string; subject: string; text: string }[] = [];
    const send = async (m: { to: string; subject: string; text: string }) => (sent.push(m), { ok: true as const });
    const soon = new Date(booking!.startsAt.getTime() - 30 * 60_000);
    expect((await sendSessionReminders(h.db, { baseUrl: "https://lms.test", send, now: istInstant("2026-11-24", "09:00") })).sent).toBe(0);
    expect((await sendSessionReminders(h.db, { baseUrl: "https://lms.test", send, now: soon })).sent).toBe(2);
    expect((await sendSessionReminders(h.db, { baseUrl: "https://lms.test", send, now: soon })).sent).toBe(0);
    expect(sent.map((m) => m.to).sort()).toEqual(["ann@example.test", "tara@example.test"]);
    expect(sent[0]!.text).toContain(`https://lms.test/sessions/${booking!.id}`);
  });

  it("writes booking emails for both people", async () => {
    const [day] = await listWeekSlots(h.db, addWeeks(WEEK, 1), now);
    const free = day!.slots.find((s) => !s.booked)!;
    const res = await bookSlot(h.db, { slotId: free.id, userId: bob, question: "Can we review my import file?" }, now);
    if (!res.ok) throw new Error(res.error);
    const [toTrainee, toTrainer] = bookedEmails(res.value, "https://lms.test");
    expect(toTrainee!.to).toBe("bob@example.test");
    expect(toTrainer!.text).toContain("Can we review my import file?");
  });

  it("issues short-lived TURN credentials in the coturn REST format", () => {
    const c = turnCredentials("secret", "user-1", 3600, new Date(0));
    expect(c.username).toBe("3600:user-1");
    // HMAC-SHA1("secret", "3600:user-1"), base64
    expect(c.credential).toMatch(/^[A-Za-z0-9+/]{27}=$/);
  });
});

describe("signalling hub", () => {
  it("introduces the two people and passes messages only to the other one", async () => {
    const { join, send, isPresent } = await import("@/lib/sessions/hub");
    const trainerInbox: string[] = [];
    const traineeInbox: string[] = [];
    const leaveTrainer = join("room-1", "trainer", "c1", (m) => trainerInbox.push(m.type));
    expect(send("room-1", "trainer", { type: "offer" })).toBe(false); // nobody to receive it yet
    const leaveTrainee = join("room-1", "trainee", "c2", (m) => traineeInbox.push(m.type));
    expect(trainerInbox).toEqual(["peer-joined"]);
    expect(traineeInbox).toEqual(["peer-joined"]);
    expect(send("room-1", "trainer", { type: "offer", data: "sdp" })).toBe(true);
    expect(traineeInbox.at(-1)).toBe("offer");
    expect(trainerInbox).not.toContain("offer");

    // A second tab of the trainee replaces the first, which is told to hang up.
    join("room-1", "trainee", "c3", (m) => traineeInbox.push(`tab2:${m.type}`));
    expect(traineeInbox).toContain("hangup");
    leaveTrainee(); // the old tab leaving does not remove the new one
    expect(isPresent("room-1", "trainee")).toBe(true);
    leaveTrainer();
    expect(traineeInbox.at(-1)).toBe("tab2:peer-left");
  });
});

describe("editing and deleting posted times", () => {
  it("lets a trainer move to another day when the earlier day passed unbooked, edit open times and delete them", async () => {
    const { removeOpenSlots, sessionDayOf, updateSlot } = await import("@/lib/services/sessions");
    const priya = await person("Priya Trainer", "priya@example.test", "trainer");
    const tue = istInstant("2026-11-24", "08:00");
    const posted = await postSlots(h.db, { trainerId: priya, date: "2026-11-24", from: "17:30", to: "18:00", lengthMinutes: 30 }, tue);
    if (!posted.ok) throw new Error(posted.error);

    // Wednesday morning: Tuesday's time passed with no booking, so Wednesday can be the session day.
    const wed = istInstant("2026-11-25", "09:00");
    expect(await sessionDayOf(h.db, priya, WEEK, wed)).toBeNull();
    const moved = await postSlots(h.db, { trainerId: priya, date: "2026-11-25", from: "16:00", to: "18:00", lengthMinutes: 30 }, wed);
    if (!moved.ok) throw new Error(moved.error);
    expect(formatSlot(moved.value[0]!)).toContain("Wed");

    // Edit an open time: new start and length, same day; overlaps and past times are refused.
    const [first, second] = moved.value;
    const edited = await updateSlot(h.db, { slotId: first!.id, trainerId: priya, from: "15:00", lengthMinutes: 45 }, wed);
    if (!edited.ok) throw new Error(edited.error);
    expect(formatSlot(edited.value)).toMatch(/3:00.*pm.*3:45.*pm/i);
    expect((await updateSlot(h.db, { slotId: first!.id, trainerId: priya, from: "16:15", lengthMinutes: 30 }, wed)).ok).toBe(false); // overlaps 16:30
    expect((await updateSlot(h.db, { slotId: first!.id, trainerId: priya, from: "08:00", lengthMinutes: 30 }, wed)).ok).toBe(false); // passed
    expect((await updateSlot(h.db, { slotId: first!.id, trainerId: trainerId, from: "15:30", lengthMinutes: 30 }, wed)).ok).toBe(false); // not theirs

    // A booked time can't be edited.
    const dee = await person("Dee Trainee", "dee@example.test");
    const booked = await bookSlot(h.db, { slotId: second!.id, userId: dee, question: "Question about stock moves" }, wed);
    if (!booked.ok) throw new Error(booked.error);
    const editBooked = await updateSlot(h.db, { slotId: second!.id, trainerId: priya, from: "17:00", lengthMinutes: 30 }, wed);
    expect(editBooked.ok).toBe(false);
    if (!editBooked.ok) expect(editBooked.error).toContain("booked");

    // "Delete all open times" removes the open ones and keeps the booked one.
    const before = await listTrainerSlots(h.db, priya, WEEK);
    const removed = await removeOpenSlots(h.db, { trainerId: priya, weekStart: WEEK });
    expect(removed).toBe(before.filter((s) => !s.booking).length);
    const after = await listTrainerSlots(h.db, priya, WEEK);
    expect(after.map((s) => s.id)).toEqual([second!.id]);

    // Cancelling the booked one, then posting the same time again, reuses the withdrawn slot.
    expect((await removeSlot(h.db, { slotId: second!.id, trainerId: priya })).ok).toBe(true);
    const again = await postSlots(h.db, { trainerId: priya, date: "2026-11-25", from: "16:30", to: "17:00", lengthMinutes: 30 }, wed);
    if (!again.ok) throw new Error(again.error);
    expect(again.value[0]!.id).toBe(second!.id);
    expect(again.value[0]!.cancelledAt).toBeNull();
  });
});
