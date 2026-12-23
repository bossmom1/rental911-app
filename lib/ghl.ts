/**
 * GoHighLevel (GHL) integration — CRM contact sync + Calendar.
 *
 * All CRM sync calls are BACKGROUND / non-blocking: failures are logged and
 * swallowed so they never break signup, onboarding, or tenant creation.
 * Calendar reads/booking are used for the Step 8 onboarding call, coaching
 * calls, and maintenance vendor scheduling.
 *
 * NOTE: Phase 1 wires the contracts and safe no-op fallbacks. Full GHL sync is
 * finished in Phase 5. When keys are absent, every function is a silent no-op.
 */

const GHL_BASE = 'https://services.leadconnectorhq.com';
const GHL_API_VERSION = '2021-07-28';

function ghlConfig() {
  const apiKey = process.env.GHL_API_KEY;
  const locationId = process.env.GHL_LOCATION_ID;
  return { apiKey, locationId, configured: Boolean(apiKey && locationId) };
}

function headers(apiKey: string) {
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    Version: GHL_API_VERSION,
  };
}

export interface GhlContactInput {
  name?: string | null;
  email: string;
  phone?: string | null;
  role: 'landlord' | 'tenant';
  tags?: string[];
}

/** POST a new contact to GHL. Non-blocking: returns false on any failure. */
export async function syncContact(input: GhlContactInput): Promise<boolean> {
  const { apiKey, locationId, configured } = ghlConfig();
  if (!configured) {
    console.warn('[ghl] not configured — skipping contact sync');
    return false;
  }
  try {
    const [firstName, ...rest] = (input.name ?? '').split(' ');
    const res = await fetch(`${GHL_BASE}/contacts/`, {
      method: 'POST',
      headers: headers(apiKey!),
      body: JSON.stringify({
        locationId,
        email: input.email,
        phone: input.phone ?? undefined,
        firstName: firstName || undefined,
        lastName: rest.join(' ') || undefined,
        tags: input.tags ?? [input.role],
      }),
    });
    if (!res.ok) throw new Error(`GHL ${res.status}: ${await res.text()}`);
    return true;
  } catch (err) {
    console.error('[ghl] syncContact failed (non-blocking):', err);
    return false;
  }
}

/** Add a tag to an existing contact (e.g. "onboarded-landlord"). Non-blocking. */
export async function addContactTag(
  contactId: string,
  tag: string
): Promise<boolean> {
  const { apiKey, configured } = ghlConfig();
  if (!configured) return false;
  try {
    const res = await fetch(`${GHL_BASE}/contacts/${contactId}/tags`, {
      method: 'POST',
      headers: headers(apiKey!),
      body: JSON.stringify({ tags: [tag] }),
    });
    if (!res.ok) throw new Error(`GHL ${res.status}: ${await res.text()}`);
    return true;
  } catch (err) {
    console.error('[ghl] addContactTag failed (non-blocking):', err);
    return false;
  }
}

/**
 * POST a new contact and return its id (unlike `syncContact`, which returns a
 * bare boolean and has existing callers depending on that contract). Needed
 * for flows that must tag/enroll the contact right after creating it, e.g.
 * landlord onboarding-fee billing. Non-blocking: returns { ok: false } on
 * any failure, same silent-degrade convention as the rest of this file.
 */
export async function createGhlContact(
  input: GhlContactInput
): Promise<{ ok: boolean; contactId?: string }> {
  const { apiKey, locationId, configured } = ghlConfig();
  if (!configured) {
    console.warn('[ghl] not configured — skipping contact creation');
    return { ok: false };
  }
  try {
    const [firstName, ...rest] = (input.name ?? '').split(' ');
    const res = await fetch(`${GHL_BASE}/contacts/`, {
      method: 'POST',
      headers: headers(apiKey!),
      body: JSON.stringify({
        locationId,
        email: input.email,
        phone: input.phone ?? undefined,
        firstName: firstName || undefined,
        lastName: rest.join(' ') || undefined,
        tags: input.tags ?? [input.role],
      }),
    });
    if (!res.ok) throw new Error(`GHL ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as { contact?: { id?: string } };
    return { ok: true, contactId: data.contact?.id };
  } catch (err) {
    console.error('[ghl] createGhlContact failed (non-blocking):', err);
    return { ok: false };
  }
}

/**
 * Enroll a contact in a GHL workflow. Non-blocking. No-ops (returns false)
 * when `workflowId` is falsy — used so a caller can pass an unset env var
 * without special-casing it, rather than guessing at a workflow id.
 */
export async function enrollInWorkflow(
  contactId: string,
  workflowId: string | null | undefined
): Promise<boolean> {
  const { apiKey, configured } = ghlConfig();
  if (!configured || !workflowId) return false;
  try {
    const res = await fetch(
      `${GHL_BASE}/contacts/${contactId}/workflow/${workflowId}`,
      {
        method: 'POST',
        headers: headers(apiKey!),
        // GHL rejects the standard `Z`-suffixed ISO string (and any
        // milliseconds) with 422 "must be a date and time with timezone
        // offset" — confirmed against the real API. It wants an explicit
        // numeric offset with no fractional seconds, e.g. 2021-06-23T03:30:00+01:00.
        body: JSON.stringify({ eventStartTime: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00') }),
      }
    );
    if (!res.ok) throw new Error(`GHL ${res.status}: ${await res.text()}`);
    return true;
  } catch (err) {
    console.error('[ghl] enrollInWorkflow failed (non-blocking):', err);
    return false;
  }
}

// ---- Bi-weekly landlord report ----------------------------------------------

/**
 * Custom field ids for the "Landlord Report" group on the Rental911 GHL
 * location (YHX66xPj7FKBT9c73bpd). These are location-specific ids from
 * GET /locations/{id}/customFields — they are NOT portable to another
 * location without re-looking them up there.
 */
const LANDLORD_REPORT_FIELD_IDS = {
  rentStatus: 'hVUakGd9IuPGDLZn6a3C', // contact.rent_status (TEXT)
  openMaintenanceCount: 'qLgZcdt8Myn6r9ACM7FG', // contact.open_maintenance_count (NUMERICAL)
  nextRenewalDate: 'bfRyXQ0s0aJzP5E0Vx0s', // contact.next_renewal_date (TEXT)
  nextRenewalUnit: 'g8eWMd3NpESSTiHjDXoB', // contact.next_renewal_unit (TEXT)
  quickWinTip: 'roELcBgeE9QrSSWBdabC', // contact.quick_win_tip (LARGE_TEXT)
} as const;

export interface LandlordReportFields {
  rentStatus: string;
  openMaintenanceCount: number;
  nextRenewalDate: string | null;
  nextRenewalUnit: string | null;
  quickWinTip: string;
}

/**
 * Push one landlord's bi-weekly report numbers onto their GHL contact,
 * matched by email via GHL's upsert-by-email behavior. The Bi-Weekly
 * Landlord Report GHL workflow's "Get Landlord Status" webhook action calls
 * our /api/ghl/landlord-status route, which calls this function and AWAITS
 * it before responding — GHL only marks that webhook step "Executed" once
 * our HTTP response comes back, so by the time the workflow's next step
 * (the report email, which merges in {{contact.rent_status}} etc.) runs,
 * these fields are already written. No extra Wait step is needed in the
 * workflow: the synchronous await here IS the wait.
 *
 * GHL's outbound Webhook action has no built-in way to write its own
 * response back into contact fields — confirmed against GHL's docs and the
 * action's own config UI (no response-mapping section exists). This push is
 * what replaces that assumption from the original build.
 */
export async function pushLandlordReportFields(
  email: string,
  fields: LandlordReportFields
): Promise<boolean> {
  const { apiKey, locationId, configured } = ghlConfig();
  if (!configured) {
    console.warn('[ghl] not configured — skipping landlord report field push');
    return false;
  }
  try {
    const res = await fetch(`${GHL_BASE}/contacts/upsert`, {
      method: 'POST',
      headers: headers(apiKey!),
      body: JSON.stringify({
        locationId,
        email,
        customFields: [
          { id: LANDLORD_REPORT_FIELD_IDS.rentStatus, field_value: fields.rentStatus },
          { id: LANDLORD_REPORT_FIELD_IDS.openMaintenanceCount, field_value: fields.openMaintenanceCount },
          { id: LANDLORD_REPORT_FIELD_IDS.nextRenewalDate, field_value: fields.nextRenewalDate ?? '' },
          { id: LANDLORD_REPORT_FIELD_IDS.nextRenewalUnit, field_value: fields.nextRenewalUnit ?? '' },
          { id: LANDLORD_REPORT_FIELD_IDS.quickWinTip, field_value: fields.quickWinTip },
        ],
        source: 'rental911-app bi-weekly report sync',
      }),
    });
    if (!res.ok) throw new Error(`GHL ${res.status}: ${await res.text()}`);
    return true;
  } catch (err) {
    console.error('[ghl] pushLandlordReportFields failed:', err);
    return false;
  }
}

// ---- Calendar ---------------------------------------------------------------

/** GET /calendars — list Christine's GHL calendars. */
export async function listCalendars(): Promise<unknown[]> {
  const { apiKey, locationId, configured } = ghlConfig();
  if (!configured) return [];
  try {
    const res = await fetch(
      `${GHL_BASE}/calendars/?locationId=${locationId}`,
      { headers: headers(apiKey!) }
    );
    if (!res.ok) throw new Error(`GHL ${res.status}`);
    const data = (await res.json()) as { calendars?: unknown[] };
    return data.calendars ?? [];
  } catch (err) {
    console.error('[ghl] listCalendars failed:', err);
    return [];
  }
}

/** GET /calendars/{id}/free-slots — available times for a calendar. */
export async function getFreeSlots(
  calendarId: string,
  startDate: number,
  endDate: number
): Promise<unknown> {
  const { apiKey, configured } = ghlConfig();
  if (!configured) return null;
  try {
    const res = await fetch(
      `${GHL_BASE}/calendars/${calendarId}/free-slots?startDate=${startDate}&endDate=${endDate}`,
      { headers: headers(apiKey!) }
    );
    if (!res.ok) throw new Error(`GHL ${res.status}`);
    return await res.json();
  } catch (err) {
    console.error('[ghl] getFreeSlots failed:', err);
    return null;
  }
}

export interface GhlBookingInput {
  calendarId: string;
  contactId: string;
  startTime: string; // ISO 8601
  title?: string;
}

/** POST /calendars/events — book an appointment. */
export async function bookCalendarEvent(
  input: GhlBookingInput
): Promise<{ ok: boolean; id?: string }> {
  const { apiKey, locationId, configured } = ghlConfig();
  if (!configured) return { ok: false };
  try {
    const res = await fetch(`${GHL_BASE}/calendars/events`, {
      method: 'POST',
      headers: headers(apiKey!),
      body: JSON.stringify({
        calendarId: input.calendarId,
        locationId,
        contactId: input.contactId,
        startTime: input.startTime,
        title: input.title ?? 'Rental911 Appointment',
      }),
    });
    if (!res.ok) throw new Error(`GHL ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as { id?: string };
    return { ok: true, id: data.id };
  } catch (err) {
    console.error('[ghl] bookCalendarEvent failed:', err);
    return { ok: false };
  }
}

/** Public iframe embed URL for the onboarding-call booking widget (Step 8). */
export const GHL_ONBOARDING_CALENDAR_EMBED =
  process.env.NEXT_PUBLIC_GHL_ONBOARDING_CALENDAR_EMBED || '';

// ---- Conversations (SMS + Email) --------------------------------------------

/** POST /conversations/messages — SMS to a contact. Non-blocking. */
export async function sendSms(contactId: string, message: string): Promise<boolean> {
  const { apiKey, configured } = ghlConfig();
  if (!configured) {
    console.warn('[ghl] not configured — skipping SMS to', contactId);
    return false;
  }
  try {
    const res = await fetch(`${GHL_BASE}/conversations/messages`, {
      method: 'POST',
      headers: headers(apiKey!),
      body: JSON.stringify({ type: 'SMS', contactId, message }),
    });
    if (!res.ok) throw new Error(`GHL ${res.status}: ${await res.text()}`);
    return true;
  } catch (err) {
    console.error('[ghl] sendSms failed (non-blocking):', err);
    return false;
  }
}

/** POST /conversations/messages — Email to a contact. Non-blocking. */
export async function sendEmail(
  contactId: string,
  subject: string,
  html: string
): Promise<boolean> {
  const { apiKey, configured } = ghlConfig();
  if (!configured) {
    console.warn('[ghl] not configured — skipping email to', contactId);
    return false;
  }
  try {
    const res = await fetch(`${GHL_BASE}/conversations/messages`, {
      method: 'POST',
      headers: headers(apiKey!),
      body: JSON.stringify({ type: 'Email', contactId, subject, html }),
    });
    if (!res.ok) throw new Error(`GHL ${res.status}: ${await res.text()}`);
    return true;
  } catch (err) {
    console.error('[ghl] sendEmail failed (non-blocking):', err);
    return false;
  }
}

/** Sends both SMS and email for a vendor dispatch notification. Each is independently non-blocking. */
export async function sendVendorDispatchNotification(
  contactId: string,
  input: { subject: string; smsText: string; emailHtml: string }
): Promise<{ smsOk: boolean; emailOk: boolean }> {
  const [smsOk, emailOk] = await Promise.all([
    sendSms(contactId, input.smsText),
    sendEmail(contactId, input.subject, input.emailHtml),
  ]);
  return { smsOk, emailOk };
}
