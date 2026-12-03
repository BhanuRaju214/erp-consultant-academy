import { and, asc, count, countDistinct, desc, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { orders, pageViews, users } from "@/lib/db/schema";

/** Browsers that announce themselves as crawlers, link previewers or scripts are not visitors. */
export function isBot(userAgent: string): boolean {
  return /bot|crawl|spider|slurp|facebookexternalhit|meta-external|preview|headless|lighthouse|curl|wget|python|go-http|java\/|axios|node-fetch/i.test(userAgent);
}

const NAMES: [RegExp, string][] = [
  [/^(ig|insta|instagram)$/, "Instagram"],
  [/^(fb|facebook|meta)$/, "Facebook"],
  [/^(google|adwords|gads)$/, "Google"],
  [/^(yt|youtube)$/, "YouTube"],
  [/^(li|linkedin)$/, "LinkedIn"],
  [/^(wa|whatsapp)$/, "WhatsApp"],
  [/^(email|newsletter|mail)$/, "Email"],
];

const REFERRERS: [RegExp, string][] = [
  [/(^|\.)instagram\.com$/, "Instagram"],
  [/(^|\.)facebook\.com$|(^|\.)fb\.com$/, "Facebook"],
  [/(^|\.)google\.[a-z.]+$/, "Google"],
  [/(^|\.)bing\.com$/, "Bing"],
  [/(^|\.)linkedin\.com$|^lnkd\.in$/, "LinkedIn"],
  [/(^|\.)youtube\.com$|^youtu\.be$/, "YouTube"],
  [/^t\.co$|(^|\.)twitter\.com$|(^|\.)x\.com$/, "X"],
  [/(^|\.)whatsapp\.com$|^wa\.me$/, "WhatsApp"],
  [/(^|\.)chatgpt\.com$/, "ChatGPT"],
];

/**
 * Names where a visit came from, from the landing page's query string and referrer:
 * UTM tags first ("Instagram ad" when utm_medium is paid), then ad click ids, then the
 * referring site. A referrer on our own host, or none at all, is "Direct".
 */
export function classifySource(input: { search: string; referrer: string; ownHost: string }): string {
  const q = new URLSearchParams(input.search);
  const utm = (q.get("utm_source") ?? "").trim().toLowerCase();
  if (utm) {
    const name = NAMES.find(([re]) => re.test(utm))?.[1] ?? utm.charAt(0).toUpperCase() + utm.slice(1);
    const paid = /^(paid|cpc|ppc|paid_?social|ads?|display)$/i.test(q.get("utm_medium") ?? "");
    return paid ? `${name} ad` : name;
  }
  if (q.get("gclid")) return "Google ad";
  if (q.get("fbclid")) return "Facebook / Instagram";
  let host = "";
  try {
    host = new URL(input.referrer).hostname.toLowerCase();
  } catch {
    return "Direct";
  }
  if (!host || host === input.ownHost.toLowerCase()) return "Direct";
  return REFERRERS.find(([re]) => re.test(host))?.[1] ?? host.replace(/^www\./, "");
}

export async function recordPageView(db: Db, view: { visitorId: string; path: string; source: string | null; utmCampaign: string | null }) {
  await db.insert(pageViews).values(view);
}

/** Ties a visitor's signed-out views to the account they signed up or in with. */
export async function linkVisitorToUser(db: Db, visitorId: string, userId: string) {
  await db
    .update(pageViews)
    .set({ userId })
    .where(and(eq(pageViews.visitorId, visitorId), isNull(pageViews.userId)));
}

const IST_OFFSET_MS = 330 * 60_000;

/** Midnight in India, `days - 1` days before today, so a 7-day report covers today and the six days before it. */
export function istRangeStart(days: number, now = new Date()): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - (days - 1)) - IST_OFFSET_MS);
}

function istDay(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export interface VisitorReport {
  since: Date;
  /** First recorded view ever, so the page can say when counting started. */
  trackingSince: Date | null;
  visitors: number;
  pageViews: number;
  registerVisitors: number;
  signups: number;
  paidOrders: number;
  daily: { day: string; visitors: number; views: number }[];
  pages: { path: string; visitors: number; views: number }[];
  sources: { source: string; visitors: number; signedUp: number }[];
}

export async function visitorReport(db: Db, days: number, now = new Date()): Promise<VisitorReport> {
  const since = istRangeStart(days, now);
  const inRange = gte(pageViews.createdAt, since);
  const day = sql<string>`to_char(${pageViews.createdAt} at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`;

  const [[totals], [first], [signups], [paid], daily, pages] = await Promise.all([
    db
      .select({
        views: count(),
        visitors: countDistinct(pageViews.visitorId),
        registerVisitors: sql<number>`count(distinct ${pageViews.visitorId}) filter (where ${pageViews.path} = '/register')`.mapWith(Number),
      })
      .from(pageViews)
      .where(inRange),
    db.select({ at: pageViews.createdAt }).from(pageViews).orderBy(asc(pageViews.createdAt)).limit(1),
    db.select({ n: count() }).from(users).where(and(eq(users.role, "student"), gte(users.createdAt, since))),
    db.select({ n: count() }).from(orders).where(and(eq(orders.status, "paid"), gte(orders.createdAt, since))),
    db.select({ day, visitors: countDistinct(pageViews.visitorId), views: count() }).from(pageViews).where(inRange).groupBy(day),
    db
      .select({ path: pageViews.path, visitors: countDistinct(pageViews.visitorId), views: count() })
      .from(pageViews)
      .where(inRange)
      .groupBy(pageViews.path)
      .orderBy(desc(countDistinct(pageViews.visitorId)), desc(count()))
      .limit(10),
  ]);

  // Each visitor counts once, under the source of their first visit in the range.
  const firstSource = db
    .selectDistinctOn([pageViews.visitorId], { visitorId: pageViews.visitorId, source: pageViews.source })
    .from(pageViews)
    .where(and(inRange, isNotNull(pageViews.source)))
    .orderBy(pageViews.visitorId, asc(pageViews.createdAt))
    .as("first_source");
  const linked = db.selectDistinct({ visitorId: pageViews.visitorId }).from(pageViews).where(and(inRange, isNotNull(pageViews.userId))).as("linked");
  const sources = await db
    .select({ source: sql<string>`${firstSource.source}`, visitors: count(), signedUp: count(linked.visitorId) })
    .from(firstSource)
    .leftJoin(linked, eq(linked.visitorId, firstSource.visitorId))
    .groupBy(firstSource.source)
    .orderBy(desc(count()));

  // Every day of the range gets a bar, including days nobody visited.
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const allDays = Array.from({ length: days }, (_, i) => {
    const key = istDay(new Date(since.getTime() + i * 86_400_000));
    const d = byDay.get(key);
    return { day: key, visitors: d?.visitors ?? 0, views: d?.views ?? 0 };
  });

  return {
    since,
    trackingSince: first?.at ?? null,
    visitors: totals?.visitors ?? 0,
    pageViews: totals?.views ?? 0,
    registerVisitors: totals?.registerVisitors ?? 0,
    signups: signups?.n ?? 0,
    paidOrders: paid?.n ?? 0,
    daily: allDays,
    pages,
    sources,
  };
}
