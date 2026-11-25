import { CalendarClock, Video } from "lucide-react";
import { requireCourseUser } from "@/lib/auth/course-access";
import { can } from "@/lib/auth/rbac";
import { getDb } from "@/lib/db";
import {
  BOOKING_CUTOFF_MINUTES,
  CANCEL_CUTOFF_MINUTES,
  addWeeks,
  formatDay,
  formatSlot,
  formatTime,
  formatWeek,
  listMyBookings,
  listWeekSlots,
  weekStartOf,
  type TrainerDay,
} from "@/lib/services/sessions";
import { BookSessionPicker, CancelBookingButton, type TrainerChoice } from "@/components/session-forms";
import { ButtonLink, Card, CardTitle, EmptyState, PageHeader } from "@/components/ui";

export const metadata = { title: "Trainer Sessions" };
export const dynamic = "force-dynamic";

/** Each trainer's posted times, grouped by day, for the picker. */
function choices(days: TrainerDay[], now: Date): TrainerChoice[] {
  const out: TrainerChoice[] = [];
  for (const d of days) {
    const byDay = new Map<string, TrainerChoice>();
    for (const s of d.slots) {
      const day = formatDay(s.startsAt);
      const c = byDay.get(day) ?? { trainerId: `${d.trainerId}:${day}`, trainerName: d.trainerName, day, slots: [] };
      // Times inside the booking cutoff show as taken.
      const closed = s.startsAt.getTime() - now.getTime() < BOOKING_CUTOFF_MINUTES * 60_000;
      c.slots.push({ id: s.id, time: `${formatTime(s.startsAt)} – ${formatTime(s.endsAt)}`, booked: s.booked || closed });
      byDay.set(day, c);
    }
    out.push(...byDay.values());
  }
  return out;
}

export default async function SessionsPage() {
  // Part of the paid course (free beginner modules don't include it).
  const user = await requireCourseUser();
  const db = await getDb();
  const now = new Date();
  const thisWeek = weekStartOf(now);
  const nextWeek = addWeeks(thisWeek, 1);
  const [mine, thisSlots, nextSlots] = await Promise.all([listMyBookings(db, user.id, now), listWeekSlots(db, thisWeek, now), listWeekSlots(db, nextWeek, now)]);
  const bookedWeeks = new Set(mine.map((b) => b.weekStart));

  const weeks = [
    { key: thisWeek, title: "This week", days: thisSlots },
    { key: nextWeek, title: "Next week", days: nextSlots },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Odoo ERP Consultant Program"
        title="Trainer sessions"
        description="Book a one-to-one video session with a trainer to clear your doubts. Trainers post their free times each week; you can book one session per week."
        actions={
          can(user.role, "sessions:host") ? (
            <ButtonLink href="/trainer/sessions" variant="secondary">
              Post your times
            </ButtonLink>
          ) : undefined
        }
      />

      <Card>
        <div className="flex items-center gap-2">
          <Video className="h-4 w-4 text-primary" />
          <CardTitle>Your sessions</CardTitle>
        </div>
        {mine.length ? (
          <ul className="mt-3 divide-y divide-border">
            {mine.map((b) => {
              const canCancel = b.startsAt.getTime() - now.getTime() >= CANCEL_CUTOFF_MINUTES * 60_000;
              return (
                <li key={b.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-fg">{formatSlot(b)}</p>
                    <p className="text-sm text-muted">with {b.trainerName}</p>
                    <p className="mt-1 line-clamp-2 text-sm text-fg">{b.question}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <CancelBookingButton bookingId={b.id} cutoffNote={canCancel ? null : `Can't be cancelled within ${CANCEL_CUTOFF_MINUTES} minutes of the start.`} />
                    <ButtonLink href={`/sessions/${b.id}`}>Join session</ButtonLink>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted">No sessions booked. Pick a time below.</p>
        )}
      </Card>

      {weeks.map((w) => {
        const list = choices(w.days, now);
        const locked = bookedWeeks.has(w.key) ? "You've booked your session for this week. Cancel it if you want a different time." : null;
        return (
          <Card key={w.key}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-primary" />
                <CardTitle>{w.title}</CardTitle>
              </div>
              <span className="text-sm text-muted">{formatWeek(w.key)} · times in IST</span>
            </div>
            <div className="mt-4">
              {list.length ? (
                <BookSessionPicker key={`${w.key}:${mine.length}`} trainers={list} lockedReason={locked} />
              ) : (
                <EmptyState title="No times posted yet">Trainers post their free times during the week. Check back soon.</EmptyState>
              )}
            </div>
          </Card>
        );
      })}
    </div>
  );
}
