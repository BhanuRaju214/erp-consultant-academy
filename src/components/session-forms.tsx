"use client";

import { useActionState, useEffect, useState } from "react";
import { CalendarCheck, Pencil, Trash2, X } from "lucide-react";
import { bookSlotAction, cancelBookingAction, postSlotsAction, removeOpenSlotsAction, removeSlotAction, updateSlotAction, type SessionFormState } from "@/app/actions/sessions";
import { Callout, Field, buttonClass, cn, inputClass, inputSmClass } from "./ui";

/* ------------------------------- trainer -------------------------------- */

export function PostSlotsForm({ minDate, maxDate, defaultDate, lengths, lockedDay }: { minDate: string; maxDate: string; defaultDate: string; lengths: readonly number[]; lockedDay: string | null }) {
  const [state, action, pending] = useActionState<SessionFormState, FormData>(postSlotsAction, {});
  return (
    <form action={action} className="space-y-4">
      {state.error && <Callout tone="danger">{state.error}</Callout>}
      {state.ok && <Callout tone="success">{state.message}</Callout>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Day" htmlFor="slot-date" hint={lockedDay ? `This week's session day is ${lockedDay}.` : "One session day per week."}>
          <input id="slot-date" name="date" type="date" required min={minDate} max={maxDate} defaultValue={defaultDate} className={inputClass} />
        </Field>
        <Field label="Free from (IST)" htmlFor="slot-from">
          <input id="slot-from" name="from" type="time" required step={60} defaultValue="16:00" className={inputClass} />
        </Field>
        <Field label="Until (IST)" htmlFor="slot-to">
          <input id="slot-to" name="to" type="time" required step={60} defaultValue="18:00" className={inputClass} />
        </Field>
        <Field label="Each session" htmlFor="slot-length">
          <select id="slot-length" name="lengthMinutes" defaultValue={30} className={inputClass}>
            {lengths.map((l) => (
              <option key={l} value={l}>
                {l} minutes
              </option>
            ))}
          </select>
        </Field>
      </div>
      <button disabled={pending} className={buttonClass("primary")}>
        <CalendarCheck className="h-4 w-4" /> {pending ? "Posting…" : "Post these times"}
      </button>
    </form>
  );
}

/**
 * Actions on one posted time. Open times can be edited (start and length) or deleted;
 * a booked one can only be cancelled, which emails the trainee.
 */
export function SlotActions({
  slotId,
  booked,
  canEdit,
  from,
  lengthMinutes,
  lengths,
  label,
}: {
  slotId: string;
  booked: boolean;
  canEdit: boolean;
  from: string;
  lengthMinutes: number;
  lengths: readonly number[];
  label: string;
}) {
  const [editing, setEditing] = useState(false);
  const [removeState, remove, removing] = useActionState<SessionFormState, FormData>(removeSlotAction, {});
  const [editState, save, saving] = useActionState<SessionFormState, FormData>(updateSlotAction, {});
  // Close the editor once a save succeeds (the page itself refreshes from the action).
  useEffect(() => {
    if (editState.ok) setEditing(false);
  }, [editState]);

  if (editing) {
    return (
      <form action={save} className="flex w-full flex-wrap items-end gap-2 sm:w-auto">
        <input type="hidden" name="slotId" value={slotId} />
        <div>
          <label htmlFor={`edit-from-${slotId}`} className="block text-xs font-medium text-muted">
            Starts (IST)
          </label>
          <input id={`edit-from-${slotId}`} name="from" type="time" step={60} required defaultValue={from} className={inputSmClass} />
        </div>
        <div>
          <label htmlFor={`edit-len-${slotId}`} className="block text-xs font-medium text-muted">
            Length
          </label>
          <select id={`edit-len-${slotId}`} name="lengthMinutes" defaultValue={lengthMinutes} className={inputSmClass}>
            {lengths.map((l) => (
              <option key={l} value={l}>
                {l} min
              </option>
            ))}
          </select>
        </div>
        <button disabled={saving} className={buttonClass("primary", "py-1.5")}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={() => setEditing(false)} className={buttonClass("ghost", "px-2 py-1.5")} aria-label="Stop editing">
          <X className="h-4 w-4" />
        </button>
        {editState.error && <p className="basis-full text-xs text-danger">{editState.error}</p>}
      </form>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-1">
      {canEdit && !booked && (
        <button type="button" onClick={() => setEditing(true)} className={buttonClass("ghost", "px-2.5 py-1.5")} aria-label={`Edit ${label}`}>
          <Pencil className="h-4 w-4" /> Edit
        </button>
      )}
      <form
        action={remove}
        onSubmit={(e) => {
          if (booked && !confirm("This time is booked. Cancel the session and email the trainee?")) e.preventDefault();
        }}
      >
        <input type="hidden" name="slotId" value={slotId} />
        <button disabled={removing} className={buttonClass("ghost", "px-2.5 py-1.5 text-danger")} aria-label={booked ? `Cancel ${label}` : `Delete ${label}`}>
          <Trash2 className="h-4 w-4" /> {booked ? "Cancel session" : "Delete"}
        </button>
      </form>
      {removeState.error && <p className="basis-full text-right text-xs text-danger">{removeState.error}</p>}
    </div>
  );
}

export function RemoveOpenSlotsButton({ weekStart, count }: { weekStart: string; count: number }) {
  return (
    <form
      action={removeOpenSlotsAction}
      onSubmit={(e) => {
        if (!confirm(`Delete all ${count} open time${count === 1 ? "" : "s"} this week? Booked sessions are kept.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="weekStart" value={weekStart} />
      <button className={buttonClass("ghost", "px-2.5 py-1.5 text-danger")}>
        <Trash2 className="h-4 w-4" /> Delete all open times
      </button>
    </form>
  );
}

/* ------------------------------- trainee -------------------------------- */

export interface SlotChoice {
  id: string;
  time: string;
  booked: boolean;
}

export interface TrainerChoice {
  trainerId: string;
  trainerName: string;
  day: string;
  slots: SlotChoice[];
}

/** Pick a free time, say what you need help with, confirm. */
export function BookSessionPicker({ trainers, lockedReason }: { trainers: TrainerChoice[]; lockedReason: string | null }) {
  const [state, action, pending] = useActionState<SessionFormState, FormData>(bookSlotAction, {});
  const [chosen, setChosen] = useState<{ id: string; label: string } | null>(null);
  if (state.ok) {
    return <Callout tone="success" title="Session booked">You'll find it under "Your sessions" above, and we've emailed you the details.</Callout>;
  }
  return (
    <div className="space-y-5">
      {lockedReason && <Callout tone="info">{lockedReason}</Callout>}
      {trainers.map((t) => (
        <div key={t.trainerId}>
          <div className="flex flex-wrap items-baseline gap-x-2">
            <h3 className="font-semibold text-fg">{t.trainerName}</h3>
            <span className="text-sm text-muted">{t.day}</span>
          </div>
          <ul className="mt-2 flex flex-wrap gap-2">
            {t.slots.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  disabled={s.booked || Boolean(lockedReason)}
                  onClick={() => setChosen({ id: s.id, label: `${t.trainerName}, ${t.day}, ${s.time}` })}
                  aria-pressed={chosen?.id === s.id}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-sm font-medium transition",
                    s.booked ? "cursor-not-allowed border-border bg-surface-2 text-muted line-through" : chosen?.id === s.id ? "border-primary bg-primary text-primary-fg" : "border-border bg-surface text-fg hover:border-primary",
                    lockedReason && !s.booked && "cursor-not-allowed opacity-60",
                  )}
                >
                  {s.time}
                  {s.booked && <span className="sr-only"> (booked)</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {chosen && !lockedReason && (
        <form action={action} className="space-y-3 rounded-xl border border-primary/40 bg-surface-2/50 p-4">
          <input type="hidden" name="slotId" value={chosen.id} />
          <p className="text-sm">
            <span className="font-semibold text-fg">Booking:</span> {chosen.label}
          </p>
          {state.error && <Callout tone="danger">{state.error}</Callout>}
          <Field label="What do you need help with?" htmlFor="session-question" hint="The trainer reads this before the session so they can prepare.">
            <textarea id="session-question" name="question" rows={4} required minLength={10} maxLength={1000} className={inputClass} placeholder="e.g. My vendor bill doesn't match the purchase order quantity after a partial receipt. How should I handle it?" />
          </Field>
          <div className="flex flex-wrap gap-2">
            <button disabled={pending} className={buttonClass("primary")}>
              {pending ? "Booking…" : "Confirm booking"}
            </button>
            <button type="button" onClick={() => setChosen(null)} className={buttonClass("ghost")}>
              Choose another time
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export function CancelBookingButton({ bookingId, cutoffNote }: { bookingId: string; cutoffNote: string | null }) {
  const [state, action, pending] = useActionState<SessionFormState, FormData>(cancelBookingAction, {});
  if (cutoffNote) return <p className="text-xs text-muted">{cutoffNote}</p>;
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!confirm("Cancel this session? The time will open for other trainees.")) e.preventDefault();
      }}
    >
      <input type="hidden" name="bookingId" value={bookingId} />
      {state.error && <p className="mb-1 text-xs text-danger">{state.error}</p>}
      <button disabled={pending} className={buttonClass("ghost", "text-danger")}>
        {pending ? "Cancelling…" : "Cancel booking"}
      </button>
    </form>
  );
}
