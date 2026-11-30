/**
 * Quick-win tip bank for the bi-weekly landlord report (GHL -> /api/ghl/landlord-status).
 *
 * Rotation is date-based, not state-based: every landlord on the same cycle sees
 * the same tip, and it advances automatically every 14 days with no field to
 * increment, no write-back, and no per-cycle manual step. Approved by Christine
 * 2026-11-30 — any wording change here must be re-approved before going live,
 * same as any other landlord-facing copy.
 */

export const QUICK_WIN_TIPS: string[] = [
  "Vacant unit coming up? Post it 30 days out, not 10 — Southern Maryland renters search 3-4 weeks ahead of their move date.",
  "Run a mid-lease walkthrough once a year, not just at move-out. Catching a small leak or a bad habit early beats a $3,000 surprise later.",
  "Screen every adult applicant 18+, separately — not just the one who signed up first. Maryland fair housing rules don't bend on this.",
  "Keep every repair request and your response time in writing. If a tenant ever claims you ignored a habitability issue, your timestamp is your defense.",
  "Raise rent at renewal, not mid-lease. A mid-term increase (outside a month-to-month) is usually unenforceable in Maryland and invites a dispute.",
  "Photograph move-in condition room by room, dated. It's the single biggest factor in winning a security deposit dispute.",
  "Confirm every tenant actually knows how to log a request through the portal — a repair reported by text or phone call instead doesn't make it into your maintenance history, and that history is what protects you if a habitability claim ever comes up.",
  "Review your lease renewal 60 days out, not 30. Rate research and paperwork take longer than people expect.",
  "Know your county's rental licensing renewal date before it lapses — a lapsed license can block you from collecting rent or filing an eviction.",
  "Keep a vendor on call before you need one. Scrambling for a plumber during an active leak costs more than having the number ready.",
];

/**
 * Deterministic bi-weekly rotation. A fixed epoch (2026-01-01) anchors the cycle
 * so the tip advances on the same real-world 14-day boundary for every landlord,
 * with no stored index to drift or collide across concurrent report sends.
 */
export function getQuickWinTip(now: Date = new Date()): string {
  const epoch = new Date('2026-01-01T00:00:00Z').getTime();
  const msPerCycle = 14 * 24 * 60 * 60 * 1000;
  const cyclesElapsed = Math.floor((now.getTime() - epoch) / msPerCycle);
  const index = ((cyclesElapsed % QUICK_WIN_TIPS.length) + QUICK_WIN_TIPS.length) % QUICK_WIN_TIPS.length;
  return QUICK_WIN_TIPS[index];
}
