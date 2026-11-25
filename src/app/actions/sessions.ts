"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePermission } from "@/lib/auth";
import { appUrl } from "@/lib/auth/cookie";
import { requireCourseUser } from "@/lib/auth/course-access";
import { getDb } from "@/lib/db";
import { sendEmail } from "@/lib/email";
import { rateLimit } from "@/lib/rate-limit";
import { bookSlot, bookedEmails, cancelBooking, cancelledEmail, postSlots, removeOpenSlots, removeSlot, updateSlot, type SessionNotice } from "@/lib/services/sessions";

export type SessionFormState = { error?: string; ok?: boolean; message?: string };

/** Emails are best-effort: a failed email never undoes a booking. */
async function notify(messages: Parameters<typeof sendEmail>[0][]) {
  await Promise.all(messages.filter((m) => m.to).map((m) => sendEmail(m).catch((err) => console.error("[sessions] email failed", err))));
}

const refresh = () => {
  revalidatePath("/sessions");
  revalidatePath("/trainer/sessions");
};

/* ------------------------------- trainer -------------------------------- */

const postSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date."),
  from: z.string().regex(/^\d{2}:\d{2}$/, "Choose a start time."),
  to: z.string().regex(/^\d{2}:\d{2}$/, "Choose an end time."),
  lengthMinutes: z.coerce.number().int(),
});

/** Trainer posts free times on their session day. */
export async function postSlotsAction(_: SessionFormState, formData: FormData): Promise<SessionFormState> {
  const trainer = await requirePermission("sessions:host");
  const parsed = postSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const res = await postSlots(await getDb(), { trainerId: trainer.id, ...parsed.data });
  if (!res.ok) return { error: res.error };
  refresh();
  return { ok: true, message: `Posted ${res.value.length} session${res.value.length === 1 ? "" : "s"}. Trainees can book them now.` };
}

/** Trainer deletes an open time, or cancels a booked one (the trainee is emailed). */
export async function removeSlotAction(_: SessionFormState, formData: FormData): Promise<SessionFormState> {
  const trainer = await requirePermission("sessions:host");
  const slotId = z.string().uuid().safeParse(formData.get("slotId"));
  if (!slotId.success) return { error: "Slot not found." };
  const res = await removeSlot(await getDb(), { slotId: slotId.data, trainerId: trainer.id, isAdmin: trainer.role === "admin" });
  if (!res.ok) return { error: res.error };
  if (res.value) await notify([cancelledEmail(res.value, await appUrl(), "trainer")]);
  refresh();
  return { ok: true };
}

const updateSchema = z.object({
  slotId: z.string().uuid(),
  from: z.string().regex(/^\d{2}:\d{2}$/, "Choose a start time."),
  lengthMinutes: z.coerce.number().int(),
});

/** Trainer changes the start time or length of an open time. */
export async function updateSlotAction(_: SessionFormState, formData: FormData): Promise<SessionFormState> {
  const trainer = await requirePermission("sessions:host");
  const parsed = updateSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const res = await updateSlot(await getDb(), { ...parsed.data, trainerId: trainer.id, isAdmin: trainer.role === "admin" });
  if (!res.ok) return { error: res.error };
  refresh();
  return { ok: true };
}

/** Trainer removes every open time in a week (booked sessions stay). */
export async function removeOpenSlotsAction(formData: FormData): Promise<void> {
  const trainer = await requirePermission("sessions:host");
  const weekStart = String(formData.get("weekStart") ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return;
  await removeOpenSlots(await getDb(), { trainerId: trainer.id, weekStart });
  refresh();
}

/* ------------------------------- trainee -------------------------------- */

const bookSchema = z.object({ slotId: z.string().uuid(), question: z.string().max(1000, "Keep it under 1,000 characters.") });

/** Trainee books a time (paid course trainees only). */
export async function bookSlotAction(_: SessionFormState, formData: FormData): Promise<SessionFormState> {
  const user = await requireCourseUser();
  if (!rateLimit(`session-book:${user.id}`, 10, 60_000)) return { error: "Too many attempts. Wait a minute and try again." };
  const parsed = bookSchema.safeParse({ slotId: formData.get("slotId"), question: formData.get("question") ?? "" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Choose a time." };
  const res = await bookSlot(await getDb(), { slotId: parsed.data.slotId, userId: user.id, question: parsed.data.question });
  if (!res.ok) return { error: res.error };
  await notify(bookedEmails(res.value as SessionNotice, await appUrl()));
  refresh();
  return { ok: true };
}

/** Trainee cancels their booking (until the cutoff); the trainer is emailed. */
export async function cancelBookingAction(_: SessionFormState, formData: FormData): Promise<SessionFormState> {
  const user = await requireCourseUser();
  const bookingId = z.string().uuid().safeParse(formData.get("bookingId"));
  if (!bookingId.success) return { error: "Booking not found." };
  const res = await cancelBooking(await getDb(), { bookingId: bookingId.data, userId: user.id });
  if (!res.ok) return { error: res.error };
  await notify([cancelledEmail(res.value, await appUrl(), "trainee")]);
  refresh();
  return { ok: true };
}
