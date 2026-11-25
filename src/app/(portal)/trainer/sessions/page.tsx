import { CalendarClock } from "lucide-react";
import { requirePermission } from "@/lib/auth";
import { getDb } from "@/lib/db";
import {
  ROOM_OPENS_MINUTES,
  SLOT_LENGTHS,
  addWeeks,
  formatDay,
  formatIst,
  formatTime,
  formatWeek,
  istDate,
  listTrainerSlots,
  sessionDayOf,
  weekRange,
  weekStartOf,
} from "@/lib/services/sessions";
import { PostSlotsForm, RemoveOpenSlotsButton, SlotActions } from "@/components/session-forms";
import { Badge, ButtonLink, Card, CardTitle, EmptyState, PageHeader } from "@/components/ui";

export const metadata = { title: "Trainer Sessions" };
export const dynamic = "force-dynamic";

/** Trainers post their free times (one day per week) and see who booked them. */
export default async function TrainerSessionsPage() {
  const trainer = await requirePermission("sessions:host");
  const db = await getDb();
  const now = new Date();
  const thisWeek = weekStartOf(now);
  const nextWeek = addWeeks(thisWeek, 1);
  const [thisSlots, nextSlots, thisDay] = await Promise.all([
    listTrainerSlots(db, trainer.id, thisWeek),
    listTrainerSlots(db, trainer.id, nextWeek),
    sessionDayOf(db, trainer.id, thisWeek, now),
  ]);
  const lastDay = istDate(new Date(weekRange(nextWeek).to.getTime() - 1));

  const weeks = [
    { key: thisWeek, title: "This week", slots: thisSlots },
    { key: nextWeek, title: "Next week", slots: nextSlots },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        compact
        title="Trainer sessions"
        description="Post the times you're free on one day each week. Trainees on the paid course book one-to-one video sessions and tell you what they need help with."
        actions={
          <ButtonLink href="/sessions" variant="secondary">
            Trainee view
          </ButtonLink>
        }
      />

      <Card>
        <CardTitle>Post your free times</CardTitle>
        <p className="mt-1 text-sm text-muted">
          The period is split into back-to-back sessions. You can add more times to your session day later; to move to a different day, remove that week's times first.
        </p>
        <div className="mt-4">
          <PostSlotsForm
            minDate={istDate(now)}
            maxDate={lastDay}
            defaultDate={istDate(now)}
            lengths={SLOT_LENGTHS}
            lockedDay={thisDay ? formatDay(thisDay) : null}
          />
        </div>
      </Card>

      {weeks.map((w) => (
        <Card key={w.key}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-primary" />
              <CardTitle>
                {w.title}
                {w.slots[0] ? ` · ${formatDay(w.slots[0].startsAt)}` : ""}
              </CardTitle>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted">
                {formatWeek(w.key)} · {w.slots.filter((s) => s.booking).length} of {w.slots.length} booked
              </span>
              {w.slots.filter((s) => !s.booking).length > 1 && <RemoveOpenSlotsButton weekStart={w.key} count={w.slots.filter((s) => !s.booking).length} />}
            </div>
          </div>
          {w.slots.length ? (
            <ul className="mt-3 divide-y divide-border">
              {w.slots.map((s) => {
                const past = s.endsAt <= now;
                return (
                  <li key={s.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold tabular-nums text-fg">
                          {formatTime(s.startsAt)} – {formatTime(s.endsAt)}
                        </span>
                        {s.booking ? <Badge tone="success">Booked</Badge> : past ? <Badge>Not booked</Badge> : <Badge tone="info">Open</Badge>}
                      </div>
                      {s.booking && (
                        <>
                          <p className="mt-1 text-sm text-fg">
                            {s.booking.traineeName} <span className="text-muted">· {s.booking.traineeEmail}</span>
                          </p>
                          <p className="mt-1 whitespace-pre-line text-sm text-muted">{s.booking.question}</p>
                        </>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        {s.booking && !past && <ButtonLink href={`/sessions/${s.booking.id}`}>Join session</ButtonLink>}
                        {/* A booked session that has started can't be changed; open times (even past ones) can be deleted. */}
                        {!(s.booking && s.startsAt <= now) && (
                          <SlotActions
                            slotId={s.id}
                            booked={Boolean(s.booking)}
                            canEdit={!past}
                            from={formatIst(s.startsAt, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}
                            lengthMinutes={Math.round((s.endsAt.getTime() - s.startsAt.getTime()) / 60_000)}
                            lengths={SLOT_LENGTHS}
                            label={`${formatTime(s.startsAt)} session`}
                          />
                        )}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="mt-3">
              <EmptyState title="No times posted">Use the form above to post your session day.</EmptyState>
            </div>
          )}
        </Card>
      ))}
      <p className="text-xs text-muted">
        The session room opens {ROOM_OPENS_MINUTES} minutes before each session. You and the trainee both get a reminder email an hour before.
      </p>
    </div>
  );
}
