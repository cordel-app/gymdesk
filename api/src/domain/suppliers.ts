// #4828 stage 3 — a supplier's fixed values, how its input is normalised, and its list's filters.
import { normalizeTaxId } from './taxProfile';
import { likeContains } from './billingEventListFilters';
import type { ListSortSpec } from './listSort';

export const SUPPLIER_TYPES = ['company', 'individual'] as const;
export const SUPPLIER_STATUSES = ['active', 'inactive'] as const;

/** ISO 3166-1 alpha-2. Wider than the gym's own `TAX_COUNTRIES`: a gym buys from anywhere. */
export const SUPPLIER_COUNTRIES: readonly string[] = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
  + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR '
  + 'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT '
  + 'JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO '
  + 'MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY '
  + 'QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO '
  + 'TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

/** ISO 4217 codes a supplier may invoice in. */
export const SUPPLIER_CURRENCIES: readonly string[] = [
  'EUR', 'USD', 'GBP', 'CHF', 'AED', 'AUD', 'BRL', 'CAD', 'CNY', 'CZK', 'DKK', 'HKD', 'HUF', 'ILS', 'INR', 'ISK',
  'JPY', 'KRW', 'MAD', 'MXN', 'NOK', 'NZD', 'PLN', 'RON', 'RSD', 'SEK', 'SGD', 'THB', 'TRY', 'TWD', 'UAH', 'ZAR',
];

/** Stored as every tax identifier is: uppercase, no separators. */
export const normalizeSupplierTaxId = (value: string): string => normalizeTaxId(value);

/** The address with its scheme (`https://` when none was typed), or null when it is not an http(s) one. */
export function normalizeWebsite(value: string): string | null {
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
  const withScheme = hasScheme ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    const web = url.protocol === 'http:' || url.protocol === 'https:';
    return web && !url.username && !url.password && url.hostname.includes('.') ? withScheme : null;
  } catch { return null; }
}

/**
 * What the audit log keeps of a supplier's values. An individual's tax id is a personal
 * document number, which the log never holds (#4784); it and the notes are only marked as set.
 */
export function supplierAuditValues(values: Record<string, unknown>, supplierType: string): Record<string, unknown> {
  const out = { ...values };
  if (out.notes) out.notes = '[hidden]';
  if (out.tax_id && supplierType === 'individual') out.tax_id = '[hidden]';
  return out;
}

export const SUPPLIER_SORT: ListSortSpec<'name' | 'tax_id' | 'created_at' | 'created_by' | 'status'> = {
  columns: { name: 's.name', tax_id: 's.tax_id', created_at: 's.created_at', created_by: 's.created_by', status: 's.status' },
  defaultKey: 'name',
  tiebreaker: 's.id',
};

export interface SupplierListFilter {
  /** Part of the trading name, of the legal name or of the tax id. */
  q?: string;
  status?: string;
  supplier_type?: string;
}

export function supplierListFilterSql(f: SupplierListFilter): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (f.q) {
    const taxId = normalizeSupplierTaxId(f.q);
    clauses.push(`(s.name LIKE ? OR s.legal_name LIKE ?${taxId ? ' OR s.tax_id LIKE ?' : ''})`);
    params.push(likeContains(f.q), likeContains(f.q), ...(taxId ? [likeContains(taxId)] : []));
  }
  if (f.status) { clauses.push('s.status = ?'); params.push(f.status); }
  if (f.supplier_type) { clauses.push('s.supplier_type = ?'); params.push(f.supplier_type); }
  return { clauses, params };
}
