import Link from "next/link";
import { ArrowRight, BookOpen, Check, Clock, Layers } from "lucide-react";
import type { ProgramCard } from "@/lib/services/programs";
import { OffBadge, ProgramCover, WasPrice, priceLabel } from "@/components/program-card";
import { LevelBadge } from "@/components/ui";

/**
 * Compact course pitch shown above the sign-up form, so visitors arriving from an
 * ad see what they're signing up for. Smaller than the catalogue card on purpose:
 * the form should still be close to the top on a phone.
 */
export function CourseSummary({ data }: { data: ProgramCard }) {
  const { program, lessonsTotal, subCourses } = data;
  const highlights = program.highlights.slice(0, 3);
  return (
    <section aria-label="Course" className="mt-6 overflow-hidden rounded-2xl border border-border bg-surface shadow-soft">
      <div className="flex gap-4 p-4">
        {/* The branded fallback cover doesn't crop well this small, so only a real cover is shown. */}
        {program.coverAssetId && (
          <div className="h-20 w-20 shrink-0 overflow-hidden rounded-xl bg-ink">
            <ProgramCover slug={program.slug} coverAssetId={program.coverAssetId} />
          </div>
        )}
        <div className="min-w-0">
          <h2 className="font-display text-lg font-semibold leading-snug text-fg">{program.title}</h2>
          {program.subtitle && <p className="mt-1 line-clamp-2 text-sm text-muted">{program.subtitle}</p>}
        </div>
      </div>

      <ul className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 text-xs text-muted">
        <li>
          <LevelBadge level={program.level} />
        </li>
        {subCourses > 0 && (
          <li className="flex items-center gap-1">
            <Layers className="h-3.5 w-3.5" aria-hidden /> {subCourses} modules
          </li>
        )}
        {lessonsTotal > 0 && (
          <li className="flex items-center gap-1">
            <BookOpen className="h-3.5 w-3.5" aria-hidden /> {lessonsTotal} lessons
          </li>
        )}
        {program.durationHours ? (
          <li className="flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" aria-hidden /> {program.durationHours}h
          </li>
        ) : null}
      </ul>

      {highlights.length > 0 && (
        <ul className="mt-3 space-y-1.5 px-4">
          {highlights.map((h) => (
            <li key={h} className="flex gap-2 text-sm text-fg">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden /> {h}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border px-4 py-3">
        <span className="flex items-center gap-2 whitespace-nowrap font-display text-lg font-semibold text-fg">
          <WasPrice program={program} className="text-base" />
          {priceLabel(program)}
          <OffBadge program={program} />
        </span>
        {/* The catalogue page needs a sign-in; the home page's course section is public. */}
        <Link href="/#course" className="inline-flex items-center gap-1 whitespace-nowrap text-sm font-semibold text-primary hover:underline">
          Course details <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      </div>
    </section>
  );
}
