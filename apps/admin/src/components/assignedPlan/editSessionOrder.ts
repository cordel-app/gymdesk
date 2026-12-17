/**
 * #4606 — the order the Assigned Plan card's one Save sends its sections in (lowest first).
 *
 * The Membership Fee's Direct Adjustment and the three Product sections are lines of the
 * assignment as it stands; a Draft's beneficiaries go last, because changing them is what makes
 * the server re-allocate those lines per member, and a line sent after that would name an
 * allocation that no longer exists.
 */
export const FEE_BENEFIT_SAVE_ORDER = 10;
export const BENEFIT_SECTION_SAVE_ORDER = { oneoff: 20, session: 21, periodical: 22 } as const;
export const BENEFICIARIES_SAVE_ORDER = 90;
