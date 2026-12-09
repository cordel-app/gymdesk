'use client';

import { useState, type CSSProperties, type ReactNode } from 'react';
import { ImagePreviewButton } from './ImagePreview';
import { memberTheme, recommendedChipStyle, sectionCardStyle } from '@/lib/memberChrome';
import { MemberPlanOverview, OptionalToggleButton, type OptionalToggle, type PlanOverviewView } from './MemberPlanOverview';

/**
 * #1122 §2–§5 — the look of the **Add Plan** catalogue: one card per plan a
 * member may choose, its price and cadence, the Promotions compatible with it
 * (each with its benefit, its duration and the action that applies it) and
 * the final price the chosen Promotion makes of it.
 *
 * It is `MemberProductsSection` (#1121) one entity over, and it resolves
 * nothing: every string arrives already translated and every amount already
 * formatted by `lib/memberPlanCatalogue.ts`, so this file calls no `t()`,
 * reads no row and spells no colour of its own (#983).
 */

export interface MemberPlanCardPromotion {
  key: string;
  heading: string;
  name: string;
  benefit?: string | null;
  duration?: string | null;
  /** *Apply promotion*, or the applied-state label. The page composes it. */
  action?: ReactNode;
  /** #4160 — the Add Plan card: the Promotion's picture and description. */
  description?: string | null;
  imageUrl?: string | null;
  imageFullUrl?: string | null;
  /** #4160 — Apply / Remove, the optional Products' own control on the Promotion. */
  toggle?: OptionalToggle | null;
}

/** #4160 — one optional Product of an Add Plan card, drawn below the plan's details. */
export interface MemberPlanOptionalProduct extends OptionalToggle {
  key: string;
  name: string;
  /** *€5.00 / Monthly*, already formatted; `null` omits the line. */
  price?: string | null;
  /** One-off / Recurring and the access it gives, already worded. */
  detail?: string | null;
  imageUrl?: string | null;
  imageFullUrl?: string | null;
}

export interface MemberPlanCardItem {
  key: string;
  name: string;
  description?: string | null;
  /** The catalogue price, formatted; `null` renders `—`. */
  price: string | null;
  frequency?: string | null;
  /** #4042 — *(incl. optionals)* beside a price that carries selected optional Products. */
  priceNote?: string | null;
  /** #3501 — `false` omits the price and the frequency entirely (a plan that charges nothing more). */
  showCharge?: boolean;
  /** *Final price* — the label and the figure, shown only once a Promotion is applied. */
  finalPriceLabel?: string | null;
  finalPrice?: string | null;
  /** #2495 — the plan's picture (thumbnail, full size); `null` draws the placeholder. */
  imageUrl?: string | null;
  imageFullUrl?: string | null;
  /** #2495 — the collapsed summary: included and optional Products, Initial Payment. */
  includedLabel?: string;
  included?: string | null;
  optionalLabel?: string;
  optional?: string | null;
  /** #4042 — one row per optional Product, its Add / Remove left of the *Optional* label. */
  optionalItems?: Array<OptionalToggle & { key: string; text: string }>;
  initial?: { label: string; value: string; note?: string | null } | null;
  expandLabel?: string;
  collapseLabel?: string;
  promotions?: MemberPlanCardPromotion[];
  /** #2426 — Billing & Duration, Products, Initial Payment and the collapsed simulation. */
  overview?: PlanOverviewView | null;
  /** #3091 — who the plan covers (the page's picker), shown with the plan's details. */
  beneficiaries?: ReactNode;
  /** The card's one action row: *Choose this plan*. */
  action?: ReactNode;
  /** #2798 — *Plan Period: start – end*, one compact line of the collapsed header (*My Plans*). */
  period?: string | null;
  /** #2744 — a status pill beside the name (*My Plans*: the plan's own status). */
  status?: ReactNode;
  /**
   * #2744 — what sits immediately below the plan name, outside the toggle: the
   * pending payment of a plan awaiting its first payment, with its actions.
   */
  notice?: ReactNode;
  /** #2744 — extra content of the expanded card (*My Plans*: dates and items). */
  details?: ReactNode;
  /**
   * #3539 — a row of *Past Plans and Products*: no card, border or frame of its
   * own (the section's one card is the frame), a hairline above every row (the first one
   * separating the list from the section header).
   */
  flat?: boolean;
  /** #3539 — the entry's type (`PLAN` / `PRODUCT`), already resolved, before the name. */
  typeLabel?: string | null;
  /** #3539 — `false` for a row with nothing more to show: no arrow, no toggle. Default true. */
  expandable?: boolean;
  /** #4160 — the *Recommended* chip's label (drawn with a star), or `null`. */
  recommended?: string | null;
  /** #4160 — the Add Plan card's optional Products, after the plan's details. */
  optionalProducts?: MemberPlanOptionalProduct[];
  optionalProductsHeading?: string;
  promotionsHeading?: string;
  /** #4160 — the collapsed card's one line naming what the member added or applied. */
  selection?: string | null;
  /** #4160 — the placeholder label of an item with no picture. */
  noImageLabel?: string;
}

export function MemberPlanCatalogue({ title, emptyLabel, items, onClose, closeLabel }: {
  title: string;
  emptyLabel: string;
  items: MemberPlanCardItem[];
  onClose: () => void;
  closeLabel: string;
}) {
  return (
    <section style={styles.section}>
      <div style={styles.headRow}>
        <h2 style={styles.heading}>{title}</h2>
        <button type="button" onClick={onClose} style={styles.closeBtn}>{closeLabel}</button>
      </div>
      {items.length === 0 ? (
        <div style={styles.emptyCard}><p style={styles.empty}>{emptyLabel}</p></div>
      ) : (
        <ul style={styles.list}>
          {items.map((item) => (
            <MemberPlanOfferCard key={item.key} item={item} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * #2495 — one plan: picture on the left (full card height, never cropped or
 * stretched, opens the image viewer without toggling the card), the compact
 * summary and the purchase button on the right, the existing details below once
 * the card is expanded. The image and the button stop their own clicks.
 */
export function MemberPlanCard({ item }: { item: MemberPlanCardItem }) {
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  const expandable = item.expandable !== false;
  const toggle = () => { if (expandable) setOpen((v) => !v); };
  const showImage = !!item.imageUrl && !broken;
  return (
    <li style={item.flat ? styles.flatRow : styles.card} data-flat-row={item.flat ? '' : undefined}>
      <div style={styles.cardRow}>
        {showImage && (
        <div style={styles.imageCol} onClick={(e) => e.stopPropagation()}>
            <ImagePreviewButton
              src={item.imageFullUrl ?? item.imageUrl} alt={item.name} title={item.name}
              description={item.description ?? null} style={{ position: 'absolute', inset: 0, display: 'block', padding: 0, border: 'none' }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={item.imageUrl!} alt={item.name} style={styles.planImage} onError={() => setBroken(true)} />
            </ImagePreviewButton>
        </div>
        )}
        <div style={item.flat ? { ...styles.summary, padding: '12px 0' } : styles.summary}>
          <div
            role={expandable ? 'button' : undefined} tabIndex={expandable ? 0 : undefined}
            aria-expanded={expandable ? open : undefined}
            style={expandable ? styles.summaryButton : { ...styles.summaryButton, cursor: 'default' }}
            onClick={toggle}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}
          >
            <div style={styles.head}>
              <span style={styles.name}>
                {expandable ? `${open ? '▾' : '▸'} ` : ''}
                {item.typeLabel && <span style={styles.typeLabel} data-entry-type>{item.typeLabel}</span>}
                {item.name}
              </span>
              <span style={styles.priceGroup}>
                {item.status}
                {item.showCharge !== false && <span style={styles.price}>{item.price ?? '—'}</span>}
                {item.showCharge !== false && item.frequency && <span style={styles.frequency}>/ {item.frequency}</span>}
                {item.showCharge !== false && item.priceNote && <span style={styles.frequency} data-incl-optionals>{item.priceNote}</span>}
              </span>
            </div>
            {item.period && <span style={styles.line} data-plan-period>{item.period}</span>}
          </div>
          {item.notice && <div onClick={(e) => e.stopPropagation()}>{item.notice}</div>}
          {(item.included || item.optional || item.optionalItems?.length || item.initial) && (
          <div style={styles.summaryButton} onClick={toggle}>
            {item.included && <span style={styles.line}><b>{item.includedLabel}</b> {item.included}</span>}
            {item.optional && <span style={styles.line}><b>{item.optionalLabel}</b> {item.optional}</span>}
            {(item.optionalItems ?? []).map((o) => (
              <span key={o.key} style={styles.optionalLine} data-optional-item>
                <OptionalToggleButton toggle={o} />
                <span><b>{item.optionalLabel}</b> {o.text}</span>
              </span>
            ))}
            {item.initial && (
              <span style={styles.line}>
                <b>{item.initial.label}</b> {item.initial.value}
                {item.initial.note && <> <span data-incl-optionals>{item.initial.note}</span></>}
              </span>
            )}
          </div>
          )}
          {item.action && <div style={styles.action} onClick={(e) => e.stopPropagation()}>{item.action}</div>}
        </div>
      </div>
      {open && expandable && (
        <div style={item.flat ? styles.flatDetails : styles.details}>
          {item.description && <p style={styles.description}>{item.description}</p>}
              {item.details}
              {item.overview && <MemberPlanOverview view={item.overview} />}
              {item.beneficiaries}
              {(item.promotions ?? []).map((promotion) => (
                <div key={promotion.key} style={styles.promotion}>
                  <span style={styles.promotionHeading}>{promotion.heading}</span>
                  <span style={styles.promotionName}>{promotion.name}</span>
                  {(promotion.benefit || promotion.duration) && (
                    <span style={styles.promotionBenefit}>
                      {[promotion.benefit, promotion.duration].filter(Boolean).join(' · ')}
                    </span>
                  )}
                  {promotion.action && <div style={styles.promotionAction}>{promotion.action}</div>}
                </div>
              ))}
              {item.finalPrice && (
                <div style={styles.finalRow}>
                  <span style={styles.finalLabel}>{item.finalPriceLabel}</span>
                  <span style={styles.finalPrice}>{item.finalPrice}</span>
                </div>
              )}
        </div>
      )}
    </li>
  );
}

/**
 * #4160 — one plan of the **Add Plan** catalogue, laid out like a My Bookings
 * card: a compact picture beside the plan's key information (name, the
 * *Recommended* chip, price, what is included, the Initial Payment). Directly
 * below the picture, at the card's full width and visible while collapsed, the
 * optional Products and then the Promotions, each with its picture and the one
 * Add / Remove (Apply / Remove) control. Tapping the information expands the
 * details under them, in normal flow — so the content under it moves down and
 * nothing is clipped; their included-items list carries the optional Products
 * too, each with an Add / Remove on the same selection as the section above
 * (#4160 stage 2). The *Add to cart* action closes the card. Presentation only,
 * like `MemberPlanCard`: every string and figure arrives resolved.
 */
export function MemberPlanOfferCard({ item }: { item: MemberPlanCardItem }) {
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((v) => !v);
  const optionals = item.optionalProducts ?? [];
  const promotions = item.promotions ?? [];
  return (
    <li style={styles.card} data-plan-offer>
      <div style={styles.offerTop}>
        <div style={styles.offerImage} onClick={(e) => e.stopPropagation()}>
          <OfferThumb
            src={item.imageUrl} full={item.imageFullUrl} alt={item.name} title={item.name}
            description={item.description ?? null} placeholder={item.noImageLabel} size={72} round={false}
          />
        </div>
        <div style={styles.offerBody}>
          <div
            role="button" tabIndex={0} aria-expanded={open} style={styles.summaryButton}
            onClick={toggle}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}
          >
            <div style={styles.offerNameRow}>
              <span style={styles.name}>{`${open ? '▾' : '▸'} `}{item.name}</span>
              {item.recommended && (
                <span style={recommendedChipStyle} data-plan-recommended>
                  <span aria-hidden="true">★</span>{item.recommended}
                </span>
              )}
            </div>
            <span style={styles.priceGroup}>
              <span style={styles.price}>{item.price ?? '—'}</span>
              {item.frequency && <span style={styles.frequency}>/ {item.frequency}</span>}
              {item.priceNote && <span style={styles.frequency} data-incl-optionals>{item.priceNote}</span>}
            </span>
            {item.included && <span style={styles.line}><b>{item.includedLabel}</b> {item.included}</span>}
            {item.initial && (
              <span style={styles.line}>
                <b>{item.initial.label}</b> {item.initial.value}
                {item.initial.note && <> <span data-incl-optionals>{item.initial.note}</span></>}
              </span>
            )}
            {item.selection && <span style={styles.line} data-plan-selection>{item.selection}</span>}
            {item.finalPrice && (
              <span style={styles.line}><b>{item.finalPriceLabel}</b> {item.finalPrice}</span>
            )}
          </div>
        </div>
      </div>
      {(optionals.length > 0 || promotions.length > 0) && (
        <div style={styles.offerSections} data-plan-offers>
          {optionals.length > 0 && (
            <div style={styles.offerSection} data-plan-optionals>
              <span style={styles.promotionHeading}>{item.optionalProductsHeading}</span>
              {optionals.map((o) => (
                <div key={o.key} style={styles.offerItem} data-optional-item>
                  <OfferThumb src={o.imageUrl} full={o.imageFullUrl} alt={o.name} title={o.name} placeholder={item.noImageLabel} size={44} round />
                  <div style={styles.offerItemText}>
                    <span style={styles.promotionName}>{o.name}</span>
                    {o.price && <span style={styles.promotionBenefit}>{o.price}</span>}
                    {o.detail && <span style={styles.promotionBenefit}>{o.detail}</span>}
                  </div>
                  <OptionalToggleButton toggle={o} />
                </div>
              ))}
            </div>
          )}
          {promotions.length > 0 && (
            <div style={styles.offerSection} data-plan-promotions>
              <span style={styles.promotionHeading}>{item.promotionsHeading}</span>
              {promotions.map((p) => (
                <div key={p.key} style={styles.offerItem} data-promotion-item>
                  <OfferThumb src={p.imageUrl} full={p.imageFullUrl} alt={p.name} title={p.name} description={p.description ?? null} placeholder={item.noImageLabel} size={44} round />
                  <div style={styles.offerItemText}>
                    <span style={styles.promotionName}>{p.name}</span>
                    {(p.benefit || p.duration) && (
                      <span style={styles.promotionBenefit}>{[p.benefit, p.duration].filter(Boolean).join(' · ')}</span>
                    )}
                    {p.description && <span style={styles.promotionBenefit}>{p.description}</span>}
                  </div>
                  {p.toggle ? <OptionalToggleButton toggle={p.toggle} /> : p.action}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {open && (
        <div style={styles.offerDetails} data-plan-details>
          {item.description && <p style={styles.description}>{item.description}</p>}
          {item.overview && <MemberPlanOverview view={item.overview} />}
          {item.beneficiaries}
        </div>
      )}
      {item.action && <div style={styles.offerAction} onClick={(e) => e.stopPropagation()}>{item.action}</div>}
    </li>
  );
}

/** #4160 — a picture that opens the image viewer, or the placeholder when there is none (or it fails). */
function OfferThumb({ src, full, alt, title, description, placeholder, size, round }: {
  src?: string | null; full?: string | null; alt: string; title: string; description?: string | null;
  placeholder?: string; size: number; round: boolean;
}) {
  const [broken, setBroken] = useState(false);
  const box: CSSProperties = {
    width: size, height: size, flexShrink: 0, borderRadius: round ? '50%' : 10, overflow: 'hidden', display: 'block',
  };
  if (!src || broken) return <span style={{ ...box, background: memberTheme.separator }} aria-hidden="true" title={placeholder} />;
  return (
    <span style={box}>
      <ImagePreviewButton src={full ?? src} alt={alt} title={title} description={description ?? null} style={{ display: 'block', padding: 0, border: 'none', width: size, height: size }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} style={{ width: size, height: size, objectFit: 'cover', display: 'block' }} onError={() => setBroken(true)} />
      </ImagePreviewButton>
    </span>
  );
}

const styles: Record<string, CSSProperties> = {
  section: { marginTop: 16 },
  headRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 12 },
  heading: { margin: 0, fontSize: 16, fontWeight: 600, color: memberTheme.title2, fontFamily: memberTheme.title2Font },
  closeBtn: { background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 13, color: memberTheme.textMuted },
  list: { listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 8 },
  card: { ...sectionCardStyle, padding: 0, overflow: 'hidden' },
  // #3539 — a flat row: no surface, border, radius or shadow of its own; the hairline is the separator role.
  flatRow: { borderTop: `1px solid ${memberTheme.separator}`, padding: 0 },
  flatDetails: { padding: '0 0 12px' },
  typeLabel: {
    display: 'inline-block', marginRight: 8, fontSize: 10.5, fontWeight: 700, letterSpacing: 0.6,
    textTransform: 'uppercase', color: memberTheme.textMuted, verticalAlign: 'middle',
  },
  details: { padding: '0 14px 12px' },
  cardRow: { display: 'flex', alignItems: 'stretch' },
  imageCol: { width: 96, flexShrink: 0, position: 'relative', alignSelf: 'stretch' },
  planImage: { height: '100%', width: '100%', objectFit: 'cover', display: 'block' },
  summary: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6, padding: '12px 14px' },
  summaryButton: { display: 'flex', flexDirection: 'column', gap: 4, cursor: 'pointer' },
  line: { fontSize: 12.5, color: memberTheme.textSecondary },
  optionalLine: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: memberTheme.textSecondary },
  head: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
  name: { fontSize: 14.5, fontWeight: 600, color: memberTheme.text, minWidth: 0 },
  priceGroup: { display: 'flex', alignItems: 'baseline', gap: 4, flexWrap: 'wrap' },
  price: { fontSize: 15, fontWeight: 700, color: memberTheme.text, fontVariantNumeric: 'tabular-nums' },
  frequency: { fontSize: 12.5, color: memberTheme.textMuted },
  description: { margin: '6px 0 0', fontSize: 13, color: memberTheme.textSecondary, lineHeight: 1.5 },
  promotion: { display: 'flex', flexDirection: 'column', gap: 2, marginTop: 10, paddingTop: 10, borderTop: `1px solid ${memberTheme.separator}` },
  promotionHeading: { fontSize: 11, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase', color: memberTheme.textMuted },
  promotionName: { fontSize: 13.5, fontWeight: 600, color: memberTheme.text },
  benefitRow: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, color: memberTheme.text },
  benefitName: { flex: 1, minWidth: 0 },
  promotionBenefit: { fontSize: 12.5, color: memberTheme.textSecondary },
  promotionAction: { display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  finalRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginTop: 10, paddingTop: 10, borderTop: `1px solid ${memberTheme.separator}` },
  finalLabel: { fontSize: 12.5, color: memberTheme.textSecondary },
  finalPrice: { fontSize: 15, fontWeight: 700, color: memberTheme.text, fontVariantNumeric: 'tabular-nums' },
  action: { display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  emptyCard: { ...sectionCardStyle, padding: '16px 14px' },
  // #4160 — the Add Plan card (`MemberPlanOfferCard`).
  offerTop: { display: 'flex', alignItems: 'flex-start', gap: 12, padding: '12px 14px 0' },
  offerImage: { flexShrink: 0 },
  offerBody: { flex: 1, minWidth: 0 },
  offerNameRow: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  offerAction: { display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, padding: '12px 14px' },
  offerSections: { padding: '0 14px', minWidth: 0 },
  offerDetails: { padding: '0 14px', minWidth: 0 },
  offerSection: { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10, paddingTop: 10, borderTop: `1px solid ${memberTheme.separator}` },
  offerItem: { display: 'flex', alignItems: 'center', gap: 10 },
  offerItemText: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 },
  empty: { margin: 0, fontSize: 13, color: memberTheme.textMuted },
};
