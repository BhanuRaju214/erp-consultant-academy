/**
 * Visitor tracking: source classification, recording, linking views to a sign-up, and the report.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "@/lib/db/client";
import { pageViews } from "@/lib/db/schema";
import { registerUser } from "@/lib/services/users";
import { classifySource, isBot, istRangeStart, linkVisitorToUser, recordPageView, visitorReport } from "@/lib/services/analytics";

let h: DbHandle;

beforeAll(async () => {
  h = await createDb({ dataDir: "memory://", url: "" });
  await h.migrate();
});

afterAll(async () => {
  await h?.close();
});

describe("classifySource", () => {
  const src = (search: string, referrer = "") => classifySource({ search, referrer, ownHost: "train.nexsademy.com" });

  it("reads UTM tags, marking paid ones as ads", () => {
    expect(src("?utm_medium=paid&utm_source=ig&utm_campaign=1202")).toBe("Instagram ad");
    expect(src("?utm_source=facebook")).toBe("Facebook");
    expect(src("?utm_source=newsletter&utm_medium=email")).toBe("Email");
    expect(src("?utm_source=partnerx")).toBe("Partnerx");
  });

  it("falls back to ad click ids, then the referring site", () => {
    expect(src("?gclid=abc")).toBe("Google ad");
    expect(src("?fbclid=abc")).toBe("Facebook / Instagram");
    expect(src("", "https://www.google.co.in/")).toBe("Google");
    expect(src("", "https://l.instagram.com/?u=x")).toBe("Instagram");
    expect(src("", "https://blog.example.org/post")).toBe("blog.example.org");
  });

  it("treats no referrer or our own site as direct", () => {
    expect(src("")).toBe("Direct");
    expect(src("", "https://train.nexsademy.com/login")).toBe("Direct");
    expect(src("", "not a url")).toBe("Direct");
  });
});

describe("isBot", () => {
  it("drops crawlers and link previews but keeps phones", () => {
    expect(isBot("facebookexternalhit/1.1")).toBe(true);
    expect(isBot("Mozilla/5.0 (compatible; Googlebot/2.1)")).toBe(true);
    expect(isBot("Mozilla/5.0 (Linux; Android 16) Instagram 457.0.0.55.73")).toBe(false);
  });
});

describe("istRangeStart", () => {
  it("starts a 7-day range at midnight India time six days back", () => {
    // 3 Dec 2026, 16:00 IST
    expect(istRangeStart(7, new Date("2026-12-03T10:30:00Z")).toISOString()).toBe("2026-11-26T18:30:00.000Z");
  });
});

describe("visitor report", () => {
  it("counts visitors, the sign-up page, sources and sign-ups traced back to their source", async () => {
    const db = h.db;
    await recordPageView(db, { visitorId: "visitor-ad-1", path: "/register", source: "Instagram ad", utmCampaign: "1202" });
    await recordPageView(db, { visitorId: "visitor-ad-1", path: "/", source: null, utmCampaign: null });
    await recordPageView(db, { visitorId: "visitor-ad-2", path: "/register", source: "Instagram ad", utmCampaign: "1202" });
    await recordPageView(db, { visitorId: "visitor-direct", path: "/", source: "Direct", utmCampaign: null });

    const reg = await registerUser(db, { name: "Ad Learner", email: "ad@example.test", password: "AdLearner20266" });
    if (!reg.ok) throw new Error(reg.error);
    await linkVisitorToUser(db, "visitor-ad-1", reg.value.id);

    const r = await visitorReport(db, 7);
    expect(r).toMatchObject({ visitors: 3, pageViews: 4, registerVisitors: 2, signups: 1, paidOrders: 0 });
    expect(r.daily).toHaveLength(7);
    expect(r.daily.at(-1)).toMatchObject({ visitors: 3, views: 4 });
    expect(r.sources).toEqual([
      { source: "Instagram ad", visitors: 2, signedUp: 1 },
      { source: "Direct", visitors: 1, signedUp: 0 },
    ]);
    expect(r.pages).toEqual(
      expect.arrayContaining([
        { path: "/register", visitors: 2, views: 2 },
        { path: "/", visitors: 2, views: 2 },
      ]),
    );

    const linked = (await db.select().from(pageViews)).filter((v) => v.userId === reg.value.id);
    expect(linked).toHaveLength(2);
  });
});
