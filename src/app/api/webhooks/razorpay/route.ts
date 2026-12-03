import { NextResponse, after } from "next/server";
import { appUrl } from "@/lib/auth/cookie";
import { getDb } from "@/lib/db";
import { notifyPurchase } from "@/lib/services/notifications";
import { verifyRazorpayWebhook } from "@/lib/razorpay";
import { applyRazorpayWebhook } from "@/lib/services/payments";

export const dynamic = "force-dynamic";

/**
 * Razorpay webhook (payment.captured, order.paid, payment.failed, refund.processed).
 * Confirms payments even if the learner closed the browser before the checkout callback.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyRazorpayWebhook(raw, req.headers.get("x-razorpay-signature"))) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }
  let event: Parameters<typeof applyRazorpayWebhook>[1];
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const db = await getDb();
  const base = await appUrl();
  // Emails go out only if this webhook (not the checkout callback) is what confirmed the payment.
  const result = await applyRazorpayWebhook(db, event, (paid) => after(() => notifyPurchase(db, paid, base)));
  console.info(`[payments] webhook ${event.event}: ${result}`);
  return NextResponse.json({ received: true });
}
