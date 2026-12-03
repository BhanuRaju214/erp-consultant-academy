import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { visitorReport, type VisitorReport } from "@/lib/services/analytics";
import { Callout, Card, EmptyState, PageHeader, Stat, cn } from "@/components/ui";

export const metadata = { title: "Visitors" };
export const dynamic = "force-dynamic";

const RANGES = [7, 30, 90] as const;

const fmtDay = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", ...opts });
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "–");

export default async function AdminVisitorsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  await requirePermission("admin:content");
  const requested = Number((await searchParams).days);
  const days = (RANGES as readonly number[]).includes(requested) ? requested : 7;
  const r = await visitorReport(await getDb(), days);
  const countingFrom = r.trackingSince && r.trackingSince > r.since ? r.trackingSince : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <PageHeader compact title="Visitors" description="People browsing the site before signing up: where they came from, what they opened and how many went on to register and buy." />
        <nav aria-label="Date range" className="flex shrink-0 rounded-lg border border-border bg-surface p-1">
          {RANGES.map((d) => (
            <Link
              key={d}
              href={`/admin/visitors?days=${d}`}
              aria-current={d === days ? "page" : undefined}
              className={cn("rounded-md px-3 py-1.5 text-sm font-semibold", d === days ? "bg-primary text-white" : "text-muted hover:text-fg")}
            >
              {d} days
            </Link>
          ))}
        </nav>
      </div>

      {countingFrom && (
        <Callout tone="info">
          Visitor counting started on {countingFrom.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}, so earlier days show no visits.
        </Callout>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <Stat label="Visitors" value={r.visitors.toLocaleString("en-IN")} hint="Not signed in" />
        <Stat label="Page views" value={r.pageViews.toLocaleString("en-IN")} />
        <Stat label="Opened sign-up" value={r.registerVisitors.toLocaleString("en-IN")} hint={`${pct(r.registerVisitors, r.visitors)} of visitors`} />
        <Stat label="Sign-ups" value={r.signups.toLocaleString("en-IN")} hint="New learner accounts" />
        <Stat label="Paid orders" value={r.paidOrders.toLocaleString("en-IN")} />
      </div>

      {r.visitors === 0 ? (
        <EmptyState title="No visits yet">Visits are counted from now on. Check back once people have opened the site.</EmptyState>
      ) : (
        <>
          <DailyChart daily={r.daily} days={days} />
          <Funnel r={r} />
          <div className="grid gap-6 lg:grid-cols-2">
            <SourcesTable sources={r.sources} />
            <PagesTable pages={r.pages} />
          </div>
        </>
      )}
    </div>
  );
}

/** Visitors per day: one bar per day, value on hover, the same numbers in a table underneath. */
function DailyChart({ daily, days }: { daily: VisitorReport["daily"]; days: number }) {
  const max = Math.max(1, ...daily.map((d) => d.visitors));
  const peak = daily.reduce((a, b) => (b.visitors > a.visitors ? b : a), daily[0]);
  const labelEvery = days <= 7 ? 1 : days <= 30 ? 5 : 15;
  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-lg font-semibold text-fg">Visitors per day</h2>
        {peak.visitors > 0 && (
          <p className="text-sm text-muted">
            Busiest: <span className="font-semibold text-fg">{fmtDay(peak.day, { day: "numeric", month: "short" })}</span> with {peak.visitors} visitors
          </p>
        )}
      </div>
      <div className="mt-6 flex h-48 items-end gap-[2px] border-b border-border" role="img" aria-label={`Visitors per day over the last ${days} days, highest ${max}`}>
        {daily.map((d) => (
          <div key={d.day} className="group relative flex h-full flex-1 items-end justify-center">
            <div
              className="w-full max-w-10 rounded-t-[4px] bg-primary transition-opacity group-hover:opacity-80"
              style={{ height: d.visitors ? `${Math.max(2, (d.visitors / max) * 100)}%` : 0 }}
            />
            <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 whitespace-nowrap rounded-lg border border-border bg-surface px-3 py-2 text-xs shadow-lift group-hover:block">
              <div className="font-semibold text-fg">{fmtDay(d.day, { weekday: "short", day: "numeric", month: "short" })}</div>
              <div className="text-muted">
                {d.visitors} visitors · {d.views} page views
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-[2px] text-[0.6875rem] text-muted">
        {daily.map((d, i) => (
          <div key={d.day} className="flex-1 text-center">
            {i % labelEvery === 0 ? fmtDay(d.day, days <= 7 ? { weekday: "short", day: "numeric" } : { day: "numeric", month: "short" }) : ""}
          </div>
        ))}
      </div>
      <details className="mt-4 text-sm">
        <summary className="cursor-pointer font-semibold text-primary">Show as table</summary>
        <table className="mt-3 w-full max-w-md text-left">
          <thead className="text-xs uppercase tracking-wider text-muted">
            <tr>
              <th className="py-1.5">Day</th>
              <th className="py-1.5 text-right">Visitors</th>
              <th className="py-1.5 text-right">Page views</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {[...daily].reverse().map((d) => (
              <tr key={d.day}>
                <td className="py-1.5 text-fg">{fmtDay(d.day, { weekday: "short", day: "numeric", month: "short" })}</td>
                <td className="py-1.5 text-right tabular-nums text-fg">{d.visitors}</td>
                <td className="py-1.5 text-right tabular-nums text-muted">{d.views}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </Card>
  );
}

/** Visited → opened sign-up → signed up → paid, each as a share of visitors. */
function Funnel({ r }: { r: VisitorReport }) {
  const steps = [
    { label: "Visited the site", n: r.visitors },
    { label: "Opened the sign-up page", n: r.registerVisitors },
    { label: "Created an account", n: r.signups },
    { label: "Bought the course", n: r.paidOrders },
  ];
  return (
    <Card>
      <h2 className="font-display text-lg font-semibold text-fg">From visit to purchase</h2>
      <ol className="mt-4 space-y-3">
        {steps.map((s) => (
          <li key={s.label}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-fg">{s.label}</span>
              <span className="tabular-nums text-muted">
                <span className="font-semibold text-fg">{s.n.toLocaleString("en-IN")}</span> · {pct(s.n, r.visitors)}
              </span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-primary" style={{ width: r.visitors ? `${Math.min(100, (s.n / r.visitors) * 100)}%` : 0 }} />
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-xs text-muted">Sign-ups and purchases count everyone in the period, including people whose visit was before counting started.</p>
    </Card>
  );
}

function SourcesTable({ sources }: { sources: VisitorReport["sources"] }) {
  return (
    <Card className="overflow-hidden p-0!">
      <h2 className="px-6 pt-5 font-display text-lg font-semibold text-fg">Where visitors came from</h2>
      <table className="mt-3 w-full text-sm">
        <thead className="bg-surface-2 text-left text-xs font-semibold uppercase tracking-wider text-muted">
          <tr>
            <th className="px-6 py-2.5">Source</th>
            <th className="px-3 py-2.5 text-right">Visitors</th>
            <th className="px-6 py-2.5 text-right">Signed up</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {sources.map((s) => (
            <tr key={s.source}>
              <td className="px-6 py-2.5 font-medium text-fg">{s.source}</td>
              <td className="px-3 py-2.5 text-right tabular-nums text-fg">{s.visitors.toLocaleString("en-IN")}</td>
              <td className="px-6 py-2.5 text-right tabular-nums text-muted">
                {s.signedUp} <span className="text-xs">({pct(s.signedUp, s.visitors)})</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function PagesTable({ pages }: { pages: VisitorReport["pages"] }) {
  return (
    <Card className="overflow-hidden p-0!">
      <h2 className="px-6 pt-5 font-display text-lg font-semibold text-fg">Most visited pages</h2>
      <table className="mt-3 w-full text-sm">
        <thead className="bg-surface-2 text-left text-xs font-semibold uppercase tracking-wider text-muted">
          <tr>
            <th className="px-6 py-2.5">Page</th>
            <th className="px-3 py-2.5 text-right">Visitors</th>
            <th className="px-6 py-2.5 text-right">Views</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {pages.map((p) => (
            <tr key={p.path}>
              <td className={cn("px-6 py-2.5 text-fg", !PAGE_NAMES[p.path] && "break-all font-mono text-xs")} title={p.path}>
                {PAGE_NAMES[p.path] ?? p.path}
              </td>
              <td className="px-3 py-2.5 text-right tabular-nums text-fg">{p.visitors.toLocaleString("en-IN")}</td>
              <td className="px-6 py-2.5 text-right tabular-nums text-muted">{p.views.toLocaleString("en-IN")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

const PAGE_NAMES: Record<string, string> = {
  "/": "Home page",
  "/register": "Sign-up page",
  "/login": "Sign-in page",
  "/forgot-password": "Forgot password",
};
