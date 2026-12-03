import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { classifySource, isBot, linkVisitorToUser, recordPageView } from "@/lib/services/analytics";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  vid: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  path: z.string().startsWith("/").max(300),
  /** Sent on the first page of a visit only: where the visitor came from. */
  landing: z.object({ search: z.string().max(2000), referrer: z.string().max(2000) }).optional(),
});

/**
 * Page-view beacon from PageViewTracker. Signed-out views are recorded; for a signed-in
 * learner it links their earlier signed-out views to the account and answers signedIn so
 * the browser stops sending. Staff are never counted.
 */
export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (isBot(req.headers.get("user-agent") ?? "") || !rateLimit(`track:${ip}`, 120, 60_000)) return NextResponse.json({});
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({}, { status: 400 });
  const { vid, path, landing } = parsed.data;
  const db = await getDb();

  const user = await getCurrentUser();
  if (user) {
    if (user.role === "student") await linkVisitorToUser(db, vid, user.id);
    return NextResponse.json({ signedIn: true });
  }
  if (/^\/(admin|trainer|api)(\/|$)/.test(path)) return NextResponse.json({});

  const ownHost = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "";
  const search = landing ? new URLSearchParams(landing.search) : null;
  await recordPageView(db, {
    visitorId: vid,
    path: path.length > 1 ? path.replace(/\/+$/, "") : path,
    source: landing ? classifySource({ search: landing.search, referrer: landing.referrer, ownHost: ownHost.split(":")[0] }) : null,
    utmCampaign: search?.get("utm_campaign")?.slice(0, 200) || null,
  });
  return NextResponse.json({});
}
