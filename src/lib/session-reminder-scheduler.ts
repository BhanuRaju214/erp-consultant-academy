import "server-only";
import { getDb } from "@/lib/db";
import { sendEmail } from "@/lib/email";
import { sendSessionReminders } from "@/lib/services/sessions";

const CHECK_EVERY_MS = 5 * 60 * 1000;

/**
 * Every 5 minutes, emails the trainee and trainer of each session starting within the
 * next hour. Runs inside the production server (started from instrumentation.ts); each
 * booking is claimed before sending, so restarts never send twice.
 */
export function startSessionReminderScheduler(): void {
  const baseUrl = process.env.APP_URL?.replace(/\/+$/, "");
  if (!baseUrl) {
    console.warn("[sessions] APP_URL is not set; session reminder emails are off.");
    return;
  }
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { sent } = await sendSessionReminders(await getDb(), { baseUrl, send: sendEmail });
      if (sent) console.info(`[sessions] sent ${sent} session reminder email(s)`);
    } catch (err) {
      console.error("[sessions] reminder run failed", err);
    } finally {
      running = false;
    }
  };
  setInterval(tick, CHECK_EVERY_MS).unref();
  setTimeout(tick, 60_000).unref();
}
