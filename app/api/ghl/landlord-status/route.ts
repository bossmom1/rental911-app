import { NextResponse, type NextRequest } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase';
import { fmtDate } from '@/lib/format';
import { getQuickWinTip } from '@/lib/quick-win-tips';

/**
 * GET /api/ghl/landlord-status?email=landlord@example.com
 *
 * Server-to-server status pull for GHL's bi-weekly landlord report workflow.
 * Returns a compact per-landlord snapshot: rent status this cycle, open
 * maintenance ticket count, and the next upcoming lease renewal. GHL calls
 * this via a Webhook action, writes the fields returned here into contact
 * custom fields, and the report email merges those fields in.
 *
 * Auth: same fail-closed shared-secret pattern as the cron routes (see
 * app/api/cron/lease-renewal-check) — `Authorization: Bearer $GHL_WEBHOOK_SECRET`.
 */

function authorized(request: NextRequest): boolean {
  const secret = process.env.GHL_WEBHOOK_SECRET;
  if (!secret) return false; // fail closed if the secret itself isn't configured
  return request.headers.get('authorization') === `Bearer ${secret}`;
}

export async function GET(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  const email = request.nextUrl.searchParams.get('email')?.trim().toLowerCase();
  if (!email) {
    return NextResponse.json({ ok: false, error: 'email query param required' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  const { data: landlord, error: landlordErr } = await admin
    .from('users')
    .select('id, full_name, email')
    .eq('email', email)
    .eq('role', 'landlord')
    .maybeSingle();

  if (landlordErr) {
    console.error('[ghl/landlord-status] landlord lookup failed:', landlordErr.message);
    return NextResponse.json({ ok: false, error: landlordErr.message }, { status: 500 });
  }
  if (!landlord) {
    return NextResponse.json({ ok: false, error: 'no landlord found for that email' }, { status: 404 });
  }

  const now = new Date();
  const cycleStart = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
  const toDateStr = (d: Date) => d.toISOString().slice(0, 10);

  // Rent status for this 2-week cycle, across this landlord's leases.
  const { data: payments, error: paymentsErr } = await admin
    .from('rent_payments')
    .select('status, due_date, lease:leases!inner(landlord_id)')
    .eq('lease.landlord_id', landlord.id)
    .gte('due_date', toDateStr(cycleStart))
    .lte('due_date', toDateStr(now));

  if (paymentsErr) {
    console.error('[ghl/landlord-status] payments query failed:', paymentsErr.message);
  }
  const paymentRows = (payments ?? []) as { status: string | null }[];
  const paidCount = paymentRows.filter((p) => p.status === 'paid').length;
  const lateCount = paymentRows.filter((p) => p.status === 'late' || p.status === 'failed').length;
  const rentStatus =
    paymentRows.length === 0
      ? 'No rent due this cycle'
      : lateCount > 0
        ? `${paidCount} paid, ${lateCount} late`
        : `All ${paidCount} collected`;

  // Open maintenance tickets.
  const { data: tickets, error: ticketsErr } = await admin
    .from('maintenance_requests')
    .select('id, status')
    .eq('landlord_id', landlord.id)
    .in('status', ['open', 'in_progress', 'vendor_assigned']);

  if (ticketsErr) {
    console.error('[ghl/landlord-status] maintenance query failed:', ticketsErr.message);
  }
  const openMaintenanceCount = (tickets ?? []).length;

  // Next upcoming lease renewal (active lease with the soonest end_date).
  const { data: nextLease, error: leaseErr } = await admin
    .from('leases')
    .select(
      `end_date,
       unit:units(unit_number, property:properties(name, address))`
    )
    .eq('landlord_id', landlord.id)
    .eq('status', 'active')
    .gt('end_date', toDateStr(now))
    .order('end_date', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (leaseErr) {
    console.error('[ghl/landlord-status] lease query failed:', leaseErr.message);
  }
  const unit = (nextLease as any)?.unit;
  const property = unit?.property;
  const nextRenewal = nextLease
    ? {
        date: fmtDate((nextLease as any).end_date),
        unitLabel:
          [property?.name || property?.address, unit?.unit_number ? `Unit ${unit.unit_number}` : null]
            .filter(Boolean)
            .join(', ') || null,
      }
    : null;

  return NextResponse.json({
    ok: true,
    landlord: { id: landlord.id, name: landlord.full_name, email: landlord.email },
    rentStatus,
    openMaintenanceCount,
    nextRenewal,
    quickWinTip: getQuickWinTip(now),
  });
}
