import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { coupons, learningPaths, programs, users, type Order, type User } from "@/lib/db/schema";
import { BRAND } from "@/lib/brand";
import { sendEmail, type EmailMessage } from "@/lib/email";
import { formatRupees } from "@/lib/gst";
import { escapeHtml } from "./reminders";

/** Who hears about new sign-ups and purchases. */
export const TEAM_ALERTS = {
  to: "info@nexsademy.com",
  cc: ["ram@nexusepm.com", "bhanu@nexusepm.com", "sashank@nexusepm.com"],
};

const istTime = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
const firstName = (name: string) => name.split(/\s+/)[0] || name;

/** Same card layout as the course reminder emails. */
function layout(heading: string, body: string, button?: { href: string; label: string }): string {
  return `<!doctype html><html><body style="margin:0;background:#f4f6fb;font-family:Arial,Helvetica,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;padding:28px">
<tr><td>
<p style="margin:0 0 4px;font-size:13px;font-weight:bold;color:#2563eb;letter-spacing:.04em;text-transform:uppercase">${BRAND.productName}</p>
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">${heading}</h1>
${body}
${button ? `<p style="margin:20px 0 24px"><a href="${button.href}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:8px">${button.label}</a></p>` : ""}
<p style="margin:0;font-size:14px;color:#4b5563">The ${BRAND.productName} team</p>
</td></tr></table>
</td></tr></table></body></html>`;
}

const para = (html: string) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.6">${html}</p>`;

function detailsTable(rows: [string, string][]): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 8px;font-size:14px;line-height:1.5">${rows
    .map(([k, v]) => `<tr><td style="padding:3px 16px 3px 0;color:#6b7280;white-space:nowrap">${escapeHtml(k)}</td><td style="padding:3px 0;font-weight:bold">${escapeHtml(v)}</td></tr>`)
    .join("")}</table>`;
}

export interface SignupDetails {
  name: string;
  email: string;
  via: "email" | "google";
  learningPath: string | null;
  at: Date;
}

export function welcomeEmail(s: SignupDetails, baseUrl: string): EmailMessage {
  const dashboard = `${baseUrl}/dashboard`;
  const text = [
    `Hi ${firstName(s.name)},`,
    "",
    `Welcome to ${BRAND.productName}! Your account is ready.`,
    `Sign in with ${s.via === "google" ? "your Google account" : s.email} to see your course, start learning and track your progress.`,
    "",
    `Go to your dashboard: ${dashboard}`,
    "",
    "Questions? Just reply to info@nexsademy.com.",
    "",
    `The ${BRAND.productName} team`,
  ].join("\n");
  const html = layout(
    `Welcome to ${BRAND.productName}, ${escapeHtml(firstName(s.name))}`,
    para("Your account is ready.") +
      para(`Sign in with ${s.via === "google" ? "your Google account" : `<strong>${escapeHtml(s.email)}</strong>`} to see your course, start learning and track your progress.`) +
      para(`Questions? Write to <a href="mailto:info@nexsademy.com" style="color:#2563eb">info@nexsademy.com</a>.`),
    { href: dashboard, label: "Go to your dashboard" },
  );
  return { to: s.email, subject: `Welcome to ${BRAND.productName}`, text, html };
}

export function signupAlertEmail(s: SignupDetails, baseUrl: string): EmailMessage {
  const rows: [string, string][] = [
    ["Name", s.name],
    ["Email", s.email],
    ["Signed up with", s.via === "google" ? "Google" : "Email and password"],
    ...(s.learningPath ? ([["Learning path", s.learningPath]] as [string, string][]) : []),
    ["When", istTime(s.at)],
  ];
  const text = ["A new learner signed up.", "", ...rows.map(([k, v]) => `${k}: ${v}`), "", `Users: ${baseUrl}/admin`, `Visitors: ${baseUrl}/admin/visitors`].join("\n");
  const html = layout("New sign-up", para("A new learner signed up.") + detailsTable(rows), { href: `${baseUrl}/admin`, label: "Open users" });
  return { to: TEAM_ALERTS.to, cc: TEAM_ALERTS.cc, subject: `New sign-up: ${s.name} (${s.email})`, text, html };
}

export interface PurchaseDetails {
  orderId: string;
  name: string;
  email: string;
  programTitle: string;
  homePath: string;
  amountPaise: number;
  invoiceNumber: string | null;
  couponCode: string | null;
  paymentMethod: string | null;
  at: Date;
}

export function purchaseConfirmationEmail(p: PurchaseDetails, baseUrl: string): EmailMessage {
  const course = `${baseUrl}${p.homePath}`;
  const invoice = `${baseUrl}/orders/${p.orderId}/invoice`;
  const text = [
    `Hi ${firstName(p.name)},`,
    "",
    `Thank you for your payment. You're now enrolled in ${p.programTitle}.`,
    `Amount paid: ${formatRupees(p.amountPaise)} (incl. GST)${p.invoiceNumber ? `, invoice ${p.invoiceNumber}` : ""}`,
    "",
    `Start the course: ${course}`,
    `Your invoice: ${invoice}`,
    "",
    `The ${BRAND.productName} team`,
  ].join("\n");
  const html = layout(
    `You're enrolled, ${escapeHtml(firstName(p.name))}`,
    para(`Thank you for your payment. You now have full access to <strong>${escapeHtml(p.programTitle)}</strong>.`) +
      detailsTable([
        ["Amount paid", `${formatRupees(p.amountPaise)} (incl. GST)`],
        ...(p.invoiceNumber ? ([["Invoice", p.invoiceNumber]] as [string, string][]) : []),
      ]) +
      para(`<a href="${invoice}" style="color:#2563eb">Download your GST invoice</a>`),
    { href: course, label: "Start the course" },
  );
  return { to: p.email, subject: `You're enrolled in ${p.programTitle}`, text, html };
}

export function purchaseAlertEmail(p: PurchaseDetails, baseUrl: string): EmailMessage {
  const rows: [string, string][] = [
    ["Learner", p.name],
    ["Email", p.email],
    ["Course", p.programTitle],
    ["Paid", `${formatRupees(p.amountPaise)} (incl. GST)`],
    ...(p.couponCode ? ([["Coupon", p.couponCode]] as [string, string][]) : []),
    ...(p.paymentMethod ? ([["Method", p.paymentMethod]] as [string, string][]) : []),
    ...(p.invoiceNumber ? ([["Invoice", p.invoiceNumber]] as [string, string][]) : []),
    ["When", istTime(p.at)],
  ];
  const text = ["A learner bought a course.", "", ...rows.map(([k, v]) => `${k}: ${v}`), "", `Orders: ${baseUrl}/admin/orders`].join("\n");
  const html = layout("New course purchase", para("A learner bought a course.") + detailsTable(rows), { href: `${baseUrl}/admin/orders`, label: "Open orders" });
  return { to: TEAM_ALERTS.to, cc: TEAM_ALERTS.cc, subject: `New purchase: ${p.name} paid ${formatRupees(p.amountPaise)} for ${p.programTitle}`, text, html };
}

/** Sends each email, logging failures; never throws, so sign-up and checkout never fail over email. */
async function sendAll(label: string, messages: EmailMessage[]) {
  const results = await Promise.allSettled(messages.map((m) => sendEmail(m)));
  results.forEach((r, i) => {
    const failed = r.status === "rejected" ? String(r.reason) : r.value.ok ? null : r.value.error;
    if (failed) console.error(`[notify] ${label}: "${messages[i].subject}" to ${messages[i].to} failed: ${failed}`);
  });
}

/** Welcome email to a new learner and a sign-up alert to the team. */
export async function notifySignup(db: Db, user: User, via: SignupDetails["via"], baseUrl: string): Promise<void> {
  try {
    if (user.role !== "student") return;
    const path = user.learningPathId
      ? (await db.select({ title: learningPaths.title }).from(learningPaths).where(eq(learningPaths.id, user.learningPathId)).limit(1))[0]?.title ?? null
      : null;
    const details: SignupDetails = { name: user.name, email: user.email, via, learningPath: path, at: user.createdAt };
    await sendAll("sign-up", [welcomeEmail(details, baseUrl), signupAlertEmail(details, baseUrl)]);
  } catch (err) {
    console.error("[notify] sign-up emails failed:", err);
  }
}

/** Enrolment confirmation to the learner and a purchase alert to the team, for a newly paid order. */
export async function notifyPurchase(db: Db, order: Order, baseUrl: string): Promise<void> {
  try {
    const [row] = await db
      .select({ name: users.name, email: users.email, programTitle: programs.title, homePath: programs.homePath, couponCode: coupons.code })
      .from(users)
      .innerJoin(programs, eq(programs.id, order.programId))
      .leftJoin(coupons, eq(coupons.id, order.couponId ?? "00000000-0000-0000-0000-000000000000"))
      .where(eq(users.id, order.userId))
      .limit(1);
    if (!row) return;
    const details: PurchaseDetails = {
      orderId: order.id,
      ...row,
      amountPaise: order.amountPaise,
      invoiceNumber: order.invoiceNumber,
      paymentMethod: order.paymentMethod,
      at: order.paidAt ?? new Date(),
    };
    await sendAll("purchase", [purchaseConfirmationEmail(details, baseUrl), purchaseAlertEmail(details, baseUrl)]);
  } catch (err) {
    console.error("[notify] purchase emails failed:", err);
  }
}
