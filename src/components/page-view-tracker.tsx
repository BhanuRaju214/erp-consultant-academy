"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

function newVisitorId(): string {
  return typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Reports each page a signed-out visitor opens to /api/track for the admin Visitors report.
 * The visitor id lives in localStorage (no cookie). Once the server says the visitor is
 * signed in, the tab stops reporting. Storage can be unavailable (private mode), so all of
 * it is best effort and never affects the page.
 */
export function PageViewTracker() {
  const pathname = usePathname();
  useEffect(() => {
    if (/^\/(admin|trainer)(\/|$)/.test(pathname)) return;
    try {
      if (sessionStorage.getItem("nx_track_off")) return;
      let vid = localStorage.getItem("nx_vid");
      if (!vid) {
        vid = newVisitorId();
        localStorage.setItem("nx_vid", vid);
      }
      const firstOfVisit = !sessionStorage.getItem("nx_visit");
      sessionStorage.setItem("nx_visit", "1");
      const body = { vid, path: pathname, ...(firstOfVisit ? { landing: { search: window.location.search, referrer: document.referrer } } : {}) };
      fetch("/api/track", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.signedIn) sessionStorage.setItem("nx_track_off", "1");
        })
        .catch(() => {});
    } catch {
      // Storage blocked: skip tracking.
    }
  }, [pathname]);
  return null;
}
