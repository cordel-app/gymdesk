/**
 * #3605: how a Billing Event's or a Payment Transaction's actor reads. The API
 * decides who acted (`domain/paymentActors.ts`); this only words it: a job
 * reads the `actor_job` key, a person their stored name, nobody `—`.
 */
export function paymentActorLabelKey(row: { actor_is_job?: boolean | null }): 'billing_events_page.actor_job' | null {
  return row.actor_is_job ? 'billing_events_page.actor_job' : null;
}

export function paymentActorLabel(
  row: { actor?: string | null; actor_is_job?: boolean | null },
  t: (key: string) => string,
): string {
  const key = paymentActorLabelKey(row);
  if (key) return t(key);
  return row.actor && row.actor.trim() !== '' ? row.actor : '—';
}
