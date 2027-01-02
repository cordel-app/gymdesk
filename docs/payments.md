# Payments

The two processes Gymdesk actually runs to take money: the **first payment** a member
makes themselves (customer-initiated, CIT) and the **recurring charge** the nightly run
makes on their stored card (merchant-initiated, MIT).

Written from the code on `main` at `0763562` (#791). Every statement below names the file
it came from, and every behaviour that does not exist yet is marked with the ticket that
would add it — this document describes what runs today, never what is planned.

- [A. First payment (CIT)](#a-first-payment-cit)
- [B. Recurring charge (MIT)](#b-recurring-charge-mit)
- [C. Reference](#c-reference)
  - [Data model](#data-model)
  - [Assigned Plan status model](#assigned-plan-status-model)
  - [Provider layer](#provider-layer)
  - [Money rules](#money-rules)
  - [Observability today](#observability-today)
  - [Manual test runbook](#manual-test-runbook)
  - [Open gaps](#open-gaps)

---

## A. First payment (CIT)

Nothing charges a member automatically until they have paid once through the hosted page:
the nightly run INNER JOINs `payment_methods` (`api/src/api/billing.ts`), and the only thing
that *stores* a card there is the payment webhook — `webhooks.ts:207` and `:277`, its
card-update and first-payment branches, are the only two `INSERT INTO payment_methods` in
the codebase (`DELETE /me/payment-method` is the only other writer, and it removes). So the
first payment is what turns an assignment into a billable one.

### A1. Member exists and has a login

| Step | Route | What it writes |
|---|---|---|
| Staff create the member | `POST /members` (`api/src/api/members.ts`) | a `members` row |
| Staff invite them | `POST /members/:id/invite` | a Clerk invitation; no Gymdesk row |
| Website self-registration (#599) | `POST /public/gyms/:gymRef/registrations` (`api/src/api/public-registrations.ts`, mounted in `app.ts:175`) | `clerkClient.invitations.createInvitation()` — an **invitation only**, no `user_memberships` row |
| The member links on first sign-in | `POST /me/link` (`meLinkRouter`, `api/src/api/me.ts:385`, mounted in `app.ts:215` **before** `tenantContext` because no membership row exists yet) | stamps the Clerk user id onto the `members` row |

Clerk **restricted mode** is a dashboard-only setting, not code — see
`docs/architecture.md` ("Required Clerk instance setting").

### A2. Staff assign a Plan

Three routes insert a `user_memberships` row, and all three write
`ASSIGNMENT_CREATION_STATUS` — **`draft`** since #1108 stage 1:

| Route | File |
|---|---|
| `POST /user-memberships` | `api/src/api/user-memberships.ts` |
| `POST /user-memberships/:id/assign-new-plan` | `api/src/api/user-memberships.ts` |
| `POST /membership-plans/:id/assign` | `api/src/api/membership-plans.ts` |

Each one, in the same transaction:

- records the transition in the audit log through `recordStatusChange()`
  (`api/src/api/billing-events.ts`; `user_membership` / `status_change`, `null → 'draft'` —
  an audit row, not a Billing Event, since #1325 PR 3);
- calls `snapshotAssignedPlan()` (`api/src/api/assigned-plan-snapshot.ts`) — the Assigned
  Plan owns the commercial configuration it was assigned with (#635 §11–§17).

What it does **not** write: a ProductSet version, a `payment_requests` row, or
a `payment_methods` row. A Draft is therefore **not billable and not bookable**: the nightly
run and `api/src/api/activity-eligibility.ts` both read `um.status = 'active'`.

### A2b. The Draft is committed

`POST /user-memberships/:id/activate` is the one `draft → active` transition, and it is
where #956's one-plan rule is enforced — the member may have been holding another plan the
whole time this one was configured, since a Draft is deliberately outside
`LIVE_ASSIGNMENT_STATUSES`. It answers `409 active_plan_exists` unless the caller confirms,
and supersedes on `confirm: true` through `supersedeLiveAssignments()` exactly as the insert
paths used to. `PUT /user-memberships/:id` refuses the flip and names this route, the way a
cancellation is refused and routed to `DELETE`.

Since #1108 stage 2 the ordinary path is **Save & Pay** — `POST /user-memberships/:id/save-and-pay`
— rather than that route: it is the point of no return for a Draft. The one-plan rule is asked
there (`409 active_plan_exists` unless `confirm: true`), so the replacement is confirmed before
the member is asked to pay, and the row moves to **`pending_payment`**: locked (it is in none of
the editable, attachable or applicable status lists), not the member's plan, not bookable, still
projected. A Draft whose first cycle owes **nothing** — a free plan, a Free Period — is committed
straight to `active` by the same route, because a pending state nothing can confirm would strand
it. Three things then move a pending row to `active`, all through the one `commitAssignment()` in
`api/src/api/assignment-commit.ts`, which supersedes whatever is still live with the confirmation
taken as given (the money has arrived, and a paid-up member must not be left planless):

- the provider's `completed` webhook (A5) — the member's own *Pay now* (`POST /me/payment-requests`
  accepts a pending row, ahead of an active one, and always asks for the whole checkout, also when
  `user_membership_id` names one plan of it) or a staff-raised checkout link (`POST /payment-requests`);
- `POST /user-memberships/:id/record-payment` — a cash / manual first payment: a `cash` attempt on
  the version's initial Billing Event (below) plus the commit, one transaction, no card stored;
- a `payment_recorded` event appended through `POST /payments` against a pending row, so the
  Payments page's own recording activates it too.

**Since #1325 PR 3b Save & Pay also creates the member's Pending Payment ProductSet version**
(`importAssignmentAsProductSet(…, { pending: true })`, in `submitForPayment()`'s transaction):
the assignment's configuration frozen as the version's own rows, and the version's **initial
`payment_recorded` Billing Event written now, with its lines** — what the version owes on its
start date, the fee and every Product dated on it. Nothing is superseded and no obligations are
generated. Every payment raised for the pending assignment is then an **attempt on that one
event** (`openInitialEventForAssignment()`): the staff link and the member's Pay now carry its
`billing_event_id` for the event's own amount, the cash payment is a `payment_requests` row of
method `cash` on it. The commit (`commitAssignment()` → `importAssignmentAsProductSet()`) finds
the pending version and activates it through `activateWithEvents()`: the Active version
superseded, its obsolete future events replaced, the new version's generated, the assignment
re-projected.

**Since #3609 staff sending a ProductSet cart to the Members App raise no attempt, and since #4121 stage 1 no Billing Event.** The Admin's Save & Pay with the Members App method moves the version to Pending Payment and nothing else: no `billing_events` row, no `payment_requests` row, no provider call. The owner's standalone cart purchases the charge includes are linked to the version first (`linkPurchaseToSet()`), so they move to Pending Payment with it rather than waiting for an event to join. While no event exists the Members App cart's `pending_amount` (and `GET /me/membership`'s `pending_membership.membership_fee`) is `commitCharge()`'s figure — the same pricing the member's Pay uses. The member's Pay (`POST /me/payment-requests`) prices the version with `commitCharge()` (a replacement version owes only what it adds) and `createProductSetCheckout()` writes the initial event under the version's row lock — so two Pays write one event — together with its first attempt; an event already written is charged at its own amount, and a Pay repeated while the previous hosted page is still unopened and unexpired hands back that same attempt instead of a second payment request. A cart cancelled before Pay leaves no Billing Event and no attempt; it has no 24-hour deadline until the member's Pay writes its event. Staff cannot use Pay now on such a version (there is no event yet): to take cash they cancel it and Save & Pay with Cash. The standalone cart's staff checkout (`POST /members/:id/product-purchases/checkout`) and a staff one-time purchase sent to the Members App are unchanged by stage 1.

**Since #4121 stage 2 the same holds for a standalone cart of one-time Products.** The staff checkout (`POST /members/:id/product-purchases/checkout`) with *Members App* (or no method) is a hand-off: the lines move to `pending_payment` in their own purchase and no Billing Event, payment request or provider order is created. The purchase's total, shown to the member and on the staff Purchases tab, is the frozen amounts of its pending lines. The member's Pay (`POST /me/purchase-history/:id/pay` or `POST /me/purchases/:id/pay`) calls `payHandedOffPurchase()`, which locks the `purchases` row and writes the `product_purchase` event, its lines, its 24-hour deadline and the first attempt once; a later or simultaneous Pay finds the event and reuses its request. Cancelled before Pay, the purchase is hard-deleted (it has no Billing Event). Cash, card terminal, a stored token and the member's own cart checkout are unchanged.

> **Decisions (2026-12-09, #4121 stage 2)** — change them here if they turn out wrong:
> - A hand-off has no deadline until the member's Pay writes its event (as stage 1).
> - To take cash after a hand-off, staff cancel the pending purchase and check out again with Cash.
> - The API-only staff routes that buy one Product directly (`POST /members/:id/product-purchases` without `draft`, and `…/:purchaseId/pay`) still open a hosted checkout at once. The Admin does not call them; they return the payment link to the caller.

**A saved-card initial charge whose provider call fails records why, and decides nothing (#4126).** The Admin's Save & Pay with the stored-card method and the staff cart checkout write the attempt before calling `executeRecurring()`. When that call throws (an HTTP error, a timeout, a lost answer), `recordProviderCallError()` (`api/src/api/provider-call-error.ts`, over `domain/providerCallError.ts`) writes `failure_code` (`provider_http_<status>`, else `provider_unreachable`) and a sanitized `failure_message` (the token, the sequence id and card-number-like runs redacted, 500 characters at most) on the attempt only while it is still `pending` with no provider status, and logs it with the attempt, event and order ids. The attempt stays `pending` and `provider_status` stays NULL: the charge may have been processed, so it is an unknown outcome the charge guard treats as unresolved, settled later by the webhook or the cleanup's read-back. An HTTP error is never read as a decline. A provider answer (a decline included) is stored as before, its own status, code and message.

**The provider's response code and message are kept for every definitive outcome (#4694).** The adapter reads them from the signed callback, the read-back and the direct charge alike (`WebhookPayload` / `ExecuteRecurringResult`: `responseCode`, `responseMessage`), and every writer stores the pair through `providerResponseOf()` (`domain/providerResponse.ts`), which trims each to its column and never fills one from the other. `settlePaymentRequest()` replaces the whole pair when it settles, card verifications included, so an earlier call's diagnosis never reads as the answer's; an in-flight answer settles nothing and writes none. *Refresh payment status* also stores them on a transaction already closed, when the answer is an outcome carrying at least one, which is how a transaction settled before this gets its values. Decisions taken: the two columns keep their names, because renaming them would break the payment writes of the API version still running during a deploy, and the API names them for what they are; the note staff type on a manual payment or a waiver, which shared the old *Reason* column, now shows under *Origin*.

**An explicit HTTP error stores the provider's own error status (#4140).** The adapter throws `ProviderHttpError`, which carries the `status` the error body names when it is an error status (`BadRequestError`). `recordProviderCallError()` writes it to `provider_status` beside the failure code and message, for every token charge (Save & Pay, the staff cart checkout, the nightly run, the saved-method confirm; staff Retry writes it on its failed attempt). `normalizePaymentStatus()` reads it as `error` and the Admin shows a red **Error**; the detail shows in Code and Message (#4694). A timeout, a connection failure or an error body naming no status stores none. An error status is not a payment status: `paymentStatusOf()` (`domain/providerPaymentStatus.ts`) answers `null` for it, and the charge guard, the edit lock and `canCancelPending()` read the attempt as one with no provider status, so the internal status, the unknown outcome and the retry rules are exactly #4126's. A token charge sends `sequence: { type: 'recurring', id }`, lowercase, which is the value MONEI validates.

**A version that follows a running one owes only what it adds (#1521, #2899).** `commitCharge()`
prices such a version (`previous_product_set_id` set) dated today as a delta against the previous
version: a carried line is not asked for again (a grown quantity owes the added units), an
**inherited** plan's Membership Fee is not asked for again, and the fee of each plan the version
**adds** — a plan whose snapshot the previous version does not link (`planSnapshotInheritedSql()`,
read through `planScheduledEvents(…, { newPlansOnly: true })`) — is owed exactly as on a first
version, Pre-paid Duration and alignment stretch included. Before #2899 every fee line was
dropped, so an Admin Draft adding a plan to a member who already held one reviewed at €0.00. A
recurring line is recognised across versions by its purchase (`line_ref`, #1865), never by its
Product (#3165): a second line of a Product the member already holds is a new obligation and its
first stretch is owed in full (matched by Product, it read as already paid and the review said
*Nothing is due today*); a plan's own Product lines carry no `line_ref` and match by Product. The
review, Save & Pay, the free activation and the Draft's initial-payment forecast group all read
this one figure, and reading it writes nothing.
A version **keeps** a running plan when any plan it holds is linked by its predecessor, whichever plan
that is (#4881 stage 3); the initial Billing Event of an assignment's Save & Pay is then this same delta.
Judged by the first plan alone, a cart that edited the first of two plans and added a Product failed to
write that event. A version's own recurring Product lines end with its **last** plan
(`versionLinesEndAt()`), so they keep billing when the plan listed first ends and another runs on.

**What a cart owes does not depend on which plan was added first (#4881 stage 4).** A first version is
priced from `product_sets.starts_at`, which is the earliest start among its plans
(`startDraftWithItsPlans()`), so a plan due today is charged today beside one that starts later; before,
a cart whose first plan started later owed nothing for it at Save & Pay. A plan that joins a schedule
opened by the same cart for a later start takes that schedule's anchor back to its own grid date
(`allocatePlanSchedule()`), so its first stretch is prorated instead of billed as a whole period.

**A plan is assigned at its current price, never the start date's window (#3886).** The regular
Membership Fee frozen onto a new assignment's plan snapshot (`plan_snapshots.membership_fee_price`)
is `currentPlanPrice()` (`api/src/api/user-memberships.ts`): the price row covering today (UTC, the
date the Plan card reports its Current price from, #547's tie-break), else the earliest row still to
start, never an older one; with no row at all it stays NULL as before. Every creation path asks it
(`POST /user-memberships`, `assign-new-plan`, `POST /membership-plans/:id/assign`, the staff
`POST /product-sets` and `POST /product-sets/:id/plans`, the Members App's plan choice and its
catalogue preview). `effectivePrice(date)` remains the window lookup, read only as the fallback for
an existing assignment that froze no fee (`regularMembershipFee()`, `snapshotFeeForAssignment()`).
Promotions discount that frozen fee as before; an existing assignment's snapshot is never repriced.

**Applying a new Plan price is a new version, never a rewrite (#3890).** *Apply new price to
assigned plans* (`POST /membership-plans/:id/pricing/apply-to-assigned-plans`) gives each running,
non-negotiated assignment a successor Product Set holding a successor plan snapshot at the new fee
(`repriceOnVersion()`, `api/src/api/assignment-reprice.ts`, through `reconfigureProjected()`): the
previous set and snapshot become `superseded` history, the copy reuses the history snapshot's applied
Promotions and keeps every line and Direct Discount, and the activation replaces the untouched future
scheduled obligations at the new price (an attempted, paid or past event is never touched). A Pending
Payment version, an owner with another version in flight, an unresolved-payment lock or an expired
Draft is answered in `refused` (with `domain/planRepriceBlocker.ts`' reason) and rolled back, and the
price row is marked `applied` only when nothing was refused, so the administrator retries once the
blocker is resolved.

**A new version never bills again what an earlier version holds (#4100).** When a version's future
obligations are generated (`materialiseScheduledEvents()`), a scheduled period is matched on the
owner's schedules (`schedule_id`, `period_start`), which a version boundary does not move; a
**one-off** obligation (no schedule: a plan's Registration Fee, a session package on the start date)
is also matched across the Product Set's history (`productSetHistoryIds()`), by its Product and its
date (the event's `billing_date` or `period_start`), in any uncancelled `payment_recorded` or
`charge_created` event of an earlier version. So a repriced (or otherwise re-versioned) plan does not
charge again a one-off its predecessor's initial payment settled, and a one-off still open on the
predecessor (due today, or attempted, both kept by the replacement) stays its one event.

**A Promotion covering the alignment stretch prices it (#3506).** A plan that joins the billing
calendar mid-period bills a prorated first stretch at the fee of the period it leads into (M5c),
with its Billing & Duration counted from the first schedule date. A Promotion's timeline is its own
(anchored on the month of its application), so where an applied Promotion governs the stretch's
own start date (`promotionGovernedFee()` in `domain/billingSimulation.ts`), the stretch is priced
from that Promotion (Personal Membership Fee Benefit applied last) and only the Pre-paid lump stays
the lead period's. Before, a one-month fee discount on the joining month was never charged at all.
The engine is the one place, so the plan simulation, Save & Pay's initial charge and the persisted
obligations move together; a stretch no Promotion governs is priced exactly as before.

**A Promotion's Pay Beforehand periods are collected up front (#3881).** #946's Pre-paid rule, one
entity over: when a Promotion has two or more Pay Beforehand periods, the first of them owes every
prepaid period, each at the Membership Fee its own period resolves to (3 periods at a €10 fixed
price are one €30 charge; 3 at 50% of €70 one €105), and the periods it covers bill no Membership
Fee (`quantity: 0`, `waive` with `prepaid_promotion`). `promotionPrepaidLump()` in
`resolvePromotionMembershipFee()` (`domain/billingSimulation.ts`) is the one place, so the
Promotion card's Billing Event Simulation, an Assigned Plan's forecast, Save & Pay and the persisted
obligations agree. Decisions taken: a single prepaid period is that period's own charge, exactly as
before; a Promotion's lump is owed once (a Promotion has no repeating cycle); on an aligned plan the
stretch is priced at one prepaid period, prorated, and collects the rest when the first schedule
date is already a covered period (joined before the 15th), else the whole lump falls on the first
schedule date (#3764). Existing persisted obligations are not regenerated: the rule reaches an
assignment the next time its obligations are generated.

**A prepaid lump that outlasts the Promotion's priced periods, and how a preview shows it (#3925).**
With a fixed €10 Membership Fee Promotion for 3 periods and 4 Pay Beforehand periods, the first
charge is €10 × 3 plus the Plan's regular fee for period 4 (the engine already resolved each period
at its own price, #3881), and the covered periods bill nothing. Two display changes, no pricing
change: (1) a display projection (the Plan card, the Promotion card and the Assigned Plan card ask
`computeBillingSimulation({ showPrepaidCovered: true })`) draws each covered period as a €0.00
Membership Fee line flagged `prepaid_covered`, read *Prepaid (€0.00)*; the persisted obligations,
Save & Pay, the Draft forecast and the member's own forecast never ask for it, so no €0 obligation is
written. (2) The Promotion-only preview has no Plan, so it reports a lump only at what the Promotion
prices and counts the periods charged at the Plan's regular fee in `plan_priced_periods` (*+ 1 period
at the Plan's regular fee*): the count is the engine's own, the difference between the projection at
its placeholder price and one euro dearer, so the placeholder never reaches an amount. Decisions
taken: the member's forecast keeps omitting covered periods (no wording for them in the Members App
yet); the Promotion's Membership Fee Simulation gains a note that it is each period's price, not the
amount charged on each date.

**The Promotion card's Membership Fee Simulation shows the cash flow (#3934).** The table reverses
#3925's "each period's price" note: the first Pay Beforehand period (the first chargeable one, after
any Free periods) reads the breakdown of every prepaid period it collects, each at its own Membership
Fee Benefit (*2 × Promotional price (50%) + 2 × Regular price*), and the later prepaid periods read
€0.00; Free periods stay *No charge* and are never in the lump. `GET /promotions/timeline` reports it
through `promotionCashFlow()`, over `promotionPrepaidLumpPeriods()` — the rule the engine's
`promotionPrepaidLump()` collects with — so the breakdown is the amount Save & Pay and the persisted
obligations charge. No pricing change. Decisions taken: a single Pay Beforehand period stays its own
charge (as in the engine); the Plan and Assigned Plan cards are unchanged (their prepaid rows already
follow the engine, the covered ones reading *No charge*).

**The lowest applicable Membership Fee wins, period by period (#3960 stage 1).** Where a
Promotion governs a date, a period the Plan's own Free or Bonus period waives now resolves to €0.00
whatever the Promotion charges (`withPlanWaivers()` in `domain/billingSimulation.ts`), narrowing
#635's "prioritize the promotion". Inside a Promotion's Pay Beforehand lump each prepaid period is
checked on its own date, and the lump is the sum of the periods' own prices, reported per period as
`ResolvedCharge.prepaidBreakdown` (`promotion` / `regular` / `plan_waiver`). Regular €100, Plan Free
Period 1, Promotion fixed €10 for 3 periods with Paid 4 and Pay Beforehand 4: the first charge is
0 + 10 + 10 + 100 = €120 and the covered periods bill nothing. A plan joining a schedule mid-period
prices its prorated stretch from the lump's first period and collects the other periods at their own
prices — it took the lump's average before, so a 10 + 10 + 10 + 100 lump billed 3 × €32.50 = €97.50
after the stretch. Decisions taken: the Plan's Paid and Pre-paid periods stay the Promotion's (the
Plan charges the regular fee there, which never undercuts a discount, and the Plan's own Pre-paid
lump is a different multi-period charge); a Promotion price above the regular fee is left as
configured (the regular fee is not a competitor, only the Plan's waivers are); the Personal
Membership Fee Benefit still stacks on the result (#772), scaled into each period of the breakdown;
existing persisted obligations are not regenerated. The explanations on the Assigned Plan, Promotion
and Initial Payment surfaces are later stages.

**A Membership Fee Promotion's Duration counts the plan's billing periods (#3777).** A Promotion
applied from now on freezes `duration_unit: 'billing_periods'` beside its `duration_months` in its
snapshot (a Draft reference reads the same from the catalogue). Its discount runs for that many
periods of the assigned plan's cadence, on the plan's billing calendar, from the later of the
application and the contract's real start — even when the Promotion has no Free / Paid / Bonus months.
The prorated first stretch is always discounted; it consumes one of the periods only when the start
falls before the cycle midpoint (the 15th monthly; two weeks into a 4-week grid cycle), otherwise
the N periods start at the first schedule date. With a Free / Paid / Bonus timeline the count runs
through Free periods too and the discount stops when the timeline ends (2 Free + 2 Paid with 3
periods: Free, Free, Paid discounted, Paid 2 regular). An application frozen before #3777 has no
`duration_unit` and keeps its calendar-month Duration bounded by the timeline, so nothing already
applied is re-priced. One place: `domain/membershipFeeBenefitWindow.ts` +
`billingPeriodFeeBenefit()` in `resolveMembershipFee()`, so every simulation, Save & Pay and the
nightly run agree.

**On or after the 15th the stretch does not consume a Promotion month (#3764).** #3024's day-15
rule now counts the Membership Fee's Promotions too: a Monthly plan joining mid-period on or after
the 15th takes the Promotion on its prorated stretch (priced as #3506 says) and every Promotion
whose timeline starts in the joining month is re-anchored on the first schedule date for the
charges after it, so a one-month free Promotion leaves the stretch **and** the first full month
free. Joined on the 1st–14th, the joining month is the Promotion's first, as before.
`makeAlignedFeeResolver()` (`domain/billingSimulation.ts`) is the one place; the fee stream and the
Assigned Plan card's Membership Fee Simulation both price through it, so the table, the Billing -
Plan Simulation, Save & Pay's initial charge and the persisted obligations agree. Obligations already
persisted are not rewritten; obligations generated after this change (a new version, the daily
window top-up) follow the rule.

**What starts in the future is owed on its own date (#4696, migration 589).** A plan or recurring
Product whose first charge falls after today is listed in the Initial Payment at €0.00 (`deferred`,
with `effective_date`, `scheduled_amount` and its real `base_price`, which the totals leave out) and its obligation is generated on that date like any
other. A cart that owes nothing else is committed by the free activation. Staff may **Pre-pay** a line
(`POST /product-sets/:id/initial-payment/prepay` · `revert-prepay`, PAYMENTS write, `{ line_key }`): its
full first charge joins the Initial Payment. The initial event is dated today and its line says what it
covers (`covers_as`, `covers_date`, `covers_key`). When that payment is **collected**, the activation
generates the scheduled event with the line marked `prepaid_at` (the collection date),
`prepaid_amount` and `prepaid_by_line_id`, charging only what is left; an event with nothing left is
settled by a completed €0.00 `prepaid` attempt, so the nightly run never selects it and no receipt or
invoice is issued for it (they belong to the initial payment). A failed or cancelled payment marks
nothing. Waive on such a line gives its first charge up. Example: a €960 plan from 1 January, assigned
on 22 December → €0.00 today and €960 on 1 January; pre-paid → €960 today and a paid €0.00 event on
1 January. With nothing collected there may be no stored card on that date: the event then follows the
nightly run's ordinary rule (*Failed* or *Overdue*, collected by staff).

**An added plan owes its own first cycle (#3441), when it is due (#4696).** The added plan's
lines are taken from its own start date with a first version's rule (`addedPlansFirstCycle()` in
`product-set-configuration.ts`, over `firstCycleEvents()`): the events on its start date and, for a
schedule with nothing on that date, its earliest event already due today. Before #3441 only what
fell on today was kept, so a plan added beside a running one that started tomorrow or last week
reviewed as *Nothing is due today* and was charged later by the nightly run instead; since #4696
that is again the rule for one that starts later, unless staff pre-pay it. The added plan's included Products are its own first cycle too, never
matched against the previous version's lines. A first cycle after today is also a future period
the engine projects, so once the version has a recorded initial payment (`payment_recorded`, not
scheduled, not cancelled) `materialiseScheduledEvents()` drops exactly those `(date, assignment)`
lines (`dropPaidFirstCycle()`), and the period is charged once — for an initial event that defers
(`defers_future_start`), only those due by its own date.

**A back-dated plan owes every period elapsed since its start (#3762).** A first version whose
start date is in the past (staff assign a plan from 16 November on 2 December) charges, in the one
Initial Payment Save & Pay collects, the prorated stretch from the start date to the schedule's
first date and every full period whose date falls after the start and **before today**, on the
plan's own cadence (monthly, 4 weeks, yearly) and with its Billing & Duration, Promotions and
proration exactly as the engine bills them: `firstCycleProjection()` runs the streams past today
and `firstCycleEvents()` keeps each elapsed date (`product-set-configuration.ts`). A period that
starts **today** is not retroactive: it is the next regular obligation, generated by
`materialiseScheduledEvents()` from today as before. The initial event's `period_end` is the day
before the plan schedule's next date after the last period paid (`initialPeriodEnd()` in
`product-set-checkout.ts`), so the paid-through date (`loadPaidThroughForSchedule()`) and a
cancellation's end date see every period it paid. The Draft forecast's Initial Payment group shows
the same lines (`coveredDates` lists each elapsed date). A start date today or later is unchanged,
and a version that replaces a running one keeps its one-cycle rule (its inherited lines were paid).

**A back-dated recurring Product owes the same, on its own schedule (#4861).** Staff may add a
recurring Product with a `starts_at` in the past or future (`POST /members/:id/product-purchases`).
A past date charges the prorated stretch and every elapsed period of the line in the Initial
Payment, for a first version (`linesDueBeforeStart()`) and for one replacing a running version
(`backdatedLinesDue()`, new lines only, by `line_ref`). Example: €30/month from 15 September, added on
30 December → €16 + 3 × €30 = €106 today, then €30 on 1 January. In a replacing version a period
starting **today** is part of that payment, as it is for a line that starts today: the schedule's
period may already hold the replaced version's obligation, so it would never be generated again. A
future date is a deferred line (#4696): €0.00 today, its prorated stretch on its own date.

**A recurring Product follows its own frequency calendar** (#3165 stage 2). When a recurring
Product line is given a schedule (`allocateItemSchedules()`), it joins an existing schedule — the
plan's included — only when that schedule bills on the Product's own calendar
(`billsOnOwnCalendar()`, `domain/scheduleAllocation.ts`): monthly on the 1st, 4 weeks on the
2026-11-02 grid, weekly on Mondays, yearly on the purchase date's own anniversary. A plan schedule
opened before the billing calendar on its start date (the 7th) is therefore not joined: the
Product opens its own schedule on the 1st, is prorated to month end and bills its full amount on
the 1st. A plan's included Products keep joining the plan's schedule. The Initial Payment states
the proration a line applied beside its name (*Prorated: 9 of 30 days*, `lineProration()` in
`domain/checkoutSummary.ts`, the engine's `prorated_days` / `period_days`), never on a full period
nor on a Membership Fee whose split charge already states its prorated stretch.

**How an Initial Payment line reads its discounts (#3360).** A line's *before discounts* is its
regular price for the stretch it charges (`lineRegularTotal()`, `domain/checkoutSummary.ts`): the
engine's `regular_price` (unit × quantity) scaled by the line's proration, so a 7-of-30-days line
is measured against 7/30 of its price and the proration is never reported as a discount (the
Summary's *Total discounts* and the review's `financial_summary.initial_discounts` both use it). A
recurring Product line with a direct discount states its **list** price as its regular price and the
direct discount as a reason of its own (`manual_adjustment`, `direct_discount`): the loaders hand
the engine the line's `list_price` and the percentage of its Direct Adjustment pair (a
`percentage_discount`; the `direct_discount_percent` column was dropped by #4339 stage 3) beside the
frozen `unit_price` (`SimulationService.listUnitPrice` / `directDiscountPercent`), and the charge is still computed from
the frozen unit price exactly as before, so no amount moves. A replacement version that only grows a
line's quantity scales that line's regular price with its charge, so both describe the added units.
Example: two €30 lockers, a 50% Promotion and a 10% direct discount, 7 of 30 days: €14.00 before
discounts, −€7.70, €6.30.

**The Initial Payment's Unit price is what one unit is charged (#3381).** The column states the
line's `charged_unit_price` (`chargedUnitPrice()`, `domain/checkoutSummary.ts`): the engine's final
`amount` ÷ quantity, so every discount, benefit, adjustment and the proration are in it once. A
prorated line also reports `charged_unit_breakdown` (`quantity × unit_price × days/period_days`,
`unit_price` being one unit's full-period price after discounts), read back from the same `amount`
and the engine's proration, never re-priced. `unit_price` (the list price) stays on the shape for
the other readers. Example: one €15 locker at 50%, 7 of 30 days: 1.75 € (1 × 7.50 € × 7/30).

**The notes of a Billing Event Line (#4853, #4855, migration 609).** `writeEventLines()` stores with each
line, an initial payment's or a scheduled obligation's, the facts its notes are worded from
(`billing_event_lines.notes`, JSON, `chargeLineNotes()` in `domain/lineNotes.ts`), read back by the Billing Event detail (`notes`).
A receipt, simplified or full invoice prints them beneath the line with its treatments, its proration
and what an initial payment already collected of it (`documentLineNotes()`), and continues on a new page when they do not fit. They explain a figure and
never change one: no amount, total or VERI*FACTU record reads them.

**Waiving one Initial Payment line (#3284 stage 2, migration 474).** While the cart is In Cart,
staff may waive one line of its Initial Payment (`POST /product-sets/:id/initial-payment/waive`,
PAYMENTS write, body `{ line_key }`) and revert it (`…/revert-waive`). Each line carries a stable
`line_key` (`initialPaymentLineKeys()`, `domain/initialPaymentWaiver.ts`: the plan assignment and
member of a fee or included Product, a recurring line's `line_ref`, a one-time purchase's id; a
repeated identity takes `#2`, `#3`). A plan is named by its plan snapshot's id, every plan alike (#4881
stage 4; migration 614 renamed the keys that named the first plan by the set). The waiver is a row of `initial_payment_waivers` on the cart
(`purchases`), and `initialCharge()` applies it after the engine priced the line: amount and net
0, quantity and regular price kept, the original reasons kept plus a `manual_adjustment` reason
coded `initial_payment_waive`. So the review's `amount_due`, the payment request, the cash/card/
Monei pay flows and the persisted `billing_event_lines` (which store the same `line_key`) are one
figure; the engine, the plan, its Promotions and every recurring obligation are untouched, and the
zero line still marks its date as paid up for the scheduled pass. Since #3440 stage 2 (owner,
26 Nov) no positive line is refused: a Membership Fee whose first charge is a prorated stretch and
a Pre-paid Duration is two lines (`splitPrepaidMembershipFees()`: the stretch keeps the fee's key,
the prepayment is keyed `<key>:prepaid` and carries the engine's lump; the stretch takes the rest,
so they sum to the original charge to the cent), each waived on its own and both persisted as
`billing_event_lines`. A waived prepayment collects nothing (amount 0, the waive reason, no money
moved); its periods stay the plan's Pre-paid ones, which the engine already bills at nothing, and
the initial event's recorded period is the prorated stretch alone (`proratedPeriodEnd()`, #3508),
so the waiver records no period as paid. The Admin asks for confirmation before waiving a line over
50 € (`waiveNeedsConfirmation()`); Revert needs none. Since stage 4 (owner, 25 Nov) a waiver may take the whole
Initial Payment to zero (`would_leave_nothing_to_pay` is gone). Save & Pay then answers
`nothing_to_pay` and the Admin commits through `POST /product-sets/:id/activate`, which for a charge
waived to zero (`isWaivedToZero()`) runs `commitWaivedInitialPayment()`
(`api/src/api/waived-initial-payment.ts`) in one transaction under the set's lock: the charge is
re-priced, the initial `payment_recorded` event is written with every line (waived ones at €0.00)
by `ensureInitialEvent()`, a completed €0.00 `waive` attempt settles it (no provider call, nothing
collected), and `activateWithEvents()` generates the obligations, which skip the period that event
covers — so the waived first period is never charged by the nightly run. A stored waiver whose line no longer exists applies to nothing.
Since stage 3 a prorated Membership Fee with no Pre-paid Duration may be waived (its `fee_split`
carries a prorated stretch only, so `prepaid_fee` applies only when `fee_split.prepaid` or
`prepaid_periods` is set), and each line whose Waive is disabled carries `waive_refusal`
(`nothing_to_waive` · `prepaid_fee`), which the Admin words beside
the disabled button.

Nothing is superseded at Save & Pay time: a payment that never arrives leaves the member's
current plan exactly as it was, and the pending row is discarded through `POST /:id/close`,
which cancels the pending version with it (`cancelPendingSetForAssignment()`; refused with
`409 payment_unresolved` while an attempt on its event is still unresolved). See
[Assigned Plan status model](#assigned-plan-status-model).

**Cancelling a Pending Payment Purchase (#3355 stage 3).** Staff cancel the whole cart from the
Member card's Purchases tab (`POST /payments/purchases/:id/cancel`, PAYMENTS write, only a
`pending_payment` purchase). `cancelPendingPurchase()` (`api/src/api/purchase-cancellation.ts`)
asks the provider about every submitted attempt first and refuses a settled or unresolved payment
under the locks, exactly as below. With any Billing Event (the purchase's own, its Product Set's
or its one-time lines') the purchase is kept `cancelled`: the set through the #2747 cancel below,
a standalone checkout's event stamped `cancelled_at` with its open attempts `expired`, its pending
one-time Products `cancelled`. With none, what it added is hard-deleted and the empty cart with it.
The plans its checkout marked `to_be_canceled` / `to_be_reactivated` are restored either way (since
this stage the #2747 cancel and the 24 h expiry restore them too). Nothing is charged or refunded.

**Cancelling a Pending Payment Product Set (#2747).** Staff (`POST /product-sets/:id/cancel`,
PAYMENTS write) and the owning member (`POST /me/product-sets/:id/cancel`) can cancel a set that
awaits its first payment, and the set is **kept** as `cancelled` (migration 410: the status plus
`cancelled_at` / `cancelled_by`), unlike the `DELETE` route, which returns it to Draft (#1991
stage 4). `api/src/api/product-set-cancellation.ts` is the one place:

1. **Ask the provider first** (`reconcileSetPayments()`, outside any transaction): every attempt
   that was submitted and is still `pending` is read back through `settleFromProviderLookup()`.
   A captured payment is settled (the set activates, and the cancel then answers
   `409 not_pending_payment`); a refusal or expiry closes the attempt; an answer with no final
   outcome only records the provider's raw status in `provider_status`.
2. **Decide under the locks** (`pendingCancellation()`, `domain/productSet.ts`): a `completed`
   attempt is `409 payment_settled`; an attempt whose outcome is unknown or that the provider
   holds `AUTHORIZED` / `PENDING_PROCESSING` is `409 payment_unresolved`; a provider `PENDING`
   (the customer never submitted the card) does not block.
3. **Cancel, deleting nothing**: the set's Billing Events are stamped `cancelled_at` (#2480's
   mechanism, amounts untouched), their open attempts closed as `expired` with `provider_status`
   left exactly as the provider reported it, the assignment it carried `cancelled` (`closed_at`,
   a `status_change` audit row), its one-time purchases `cancelled`, its plan snapshots follow
   the set. The owner's in-flight slot is free again. A second cancel answers 200 and changes
   nothing.

Since stage 2 this is what every Cancel button on a version awaiting payment does in the Admin,
after a confirmation. The Members App's Cancel is #3309's, below.

**A checkout awaiting payment expires after 24 hours (#3307 stage 3, migration 483).** This
replaces #1991 stage 4's two-hour return to Draft (and its "the latest attempt is `expired`"
trigger): `POST /billing/cleanup` runs `expirePendingPayments()` (same module) over every set
pending for `PENDING_EXPIRY_HOURS` (24) since `product_sets.pending_at`. Each one goes through
steps 1 and 2 above and then step 3 with `{ expire: true }`, which differs only in what it writes:
the events also take `billing_events.expired_at`, and since #3864 (migration 532) the outcome is
**persisted** on both entities: the event's `billing_events.status` is **`expired_24h`**
(`persistedBillingEventStatus()`'s first branch; it keeps `cancelled_at`, so every reader of money,
actions and queues still sees a closed event) and the open attempts it closes are
`payment_requests.status = 'expired_24h'` rather than `expired`. Both read **Expired 24h**
everywhere. A page-token expiry (10 minutes, unopened link) and a provider expiry stay `expired`,
a staff cancellation leaves the event `cancelled` and its attempts `expired`, a member's
cancellation its attempts `cancelled`. A late `completed` webhook on an `expired_24h` attempt is
recorded (the attempt becomes `completed`) and activates nothing; the event stays `expired_24h`.
Migration 532 backfills every event with `expired_at` and only the attempts the Billing Event
audit trail (#3571, `system_source` `pending_expiry`) shows the expiry closed; older ones stay
`expired`. The one-time purchases still `pending_payment` —
linked to the set or joined from the cart — become **`cancelled`**, as with any cancelled checkout
(#3307 stage 7, migration 489: `expired_24h` is never a purchase status; the set and
its plan stay `cancelled` too, and products in any other status are untouched). The
actor is `System`. A captured payment activates the set; an in-flight or unknown one leaves it
pending for the next run; a second run finds no pending set and changes nothing. The response
reports `pending_payments_expired`.

**Since #3865 (migration 533) the 24 hours are the Billing Event's, not the Product Set's.**
`billing_events.expires_at` is the one persisted checkout deadline (there is no
`payment_requests.expires_at`, and `page_token_expires` keeps its 10-minute meaning). Its two
writers are `api/checkout-deadline.ts`: `startCheckoutDeadline()` gives a checkout event
`created_at + 24 h` when it is created — a Product Set's initial event (`ensureInitialEvent()`,
also when staff send it to the Members App with no attempt), a standalone one-time purchase's
hosted checkout (`startProductPurchase()`) and a Members App cart checkout (`startCartCheckout()`,
`members_app` flow only) — and `resetCheckoutDeadline()`, called by `recordPaymentAttempt()` in the
transaction that inserted the attempt, moves it to that attempt's `created_at + 24 h` on an open
event that already has one. A scheduled obligation, a staff ledger row, a staff cash/card/token
charge never get a deadline, so Pay now or Retry on a recurring obligation never enters this flow.
The cleanup step is `expireDueCheckouts()` (`api/checkout-expiry.ts`): it selects the due events
(`dueCheckoutEventSql()`: `expires_at <= now`, not cancelled, `payment_recorded` /
`product_purchase`, persisted `pending` or `failed`), asks the provider about each one's submitted
pending attempts first (#2087's read-back), then closes it under its locks — a Product Set's event
through `cancelPendingProductSet(…, { expire: true })` (which now re-checks the event's deadline and
answers `not_due` when a new attempt moved it), a standalone event through
`expireStandaloneCheckout()`: its pending attempts `expired_24h`, `cancelled_at` + `expired_at`, and
only the purchases linked to that event (`billing_event_{oneoff,session}_snapshots`) `cancelled`, the
cart re-derived from what remains. A settled payment completes instead, an in-flight or unknown one
leaves the event due for the next run without moving the deadline. **A failed or link-expired attempt
on a checkout with a deadline no longer cancels its purchases** (`cancelProductPurchase()` and
`cancelAbandonedPurchases()` skip an event with `expires_at`): the member may pay again until the
event expires. A staff stored-token charge has no deadline and its failure still cancels at once.
Migration 533 backfills the deadline for open checkouts: a pending set's initial event takes the
later of the set's old clock and its latest attempt, + 24 h (never earlier than the old rule), a
standalone `product_purchase` event with a pending purchase its latest attempt (else its creation)
+ 24 h; every other row keeps NULL. The Products Summary's countdown reads the event's deadline.

**A member cancelling their own pending payment (#3309).** `POST /me/product-sets/:id/cancel`
ends the **payment attempt**, not the purchase: `returnCancelledCheckoutToCart()` (same module)
runs the same provider read-back and the same `pendingCancellation()` guard, then closes the set's
open attempts as **`cancelled`** (migration 477 widens `chk_payment_requests_status`; `expired`
stays a real timeout, and `provider_status` keeps whatever the provider answered), stamps the
initial event `cancelled_at` (kept, with its lines and amount, in the payment history), unlinks
the set's one-time purchases and the standalone cart purchases it joined from that event and
moves the set, its purchases and its linked assignment back to **`in_cart`** with the
configuration untouched. The member pays again through the existing Save & Pay, which writes a
**new** initial event (`ensureInitialEvent()` ignores a cancelled one) and a new attempt on it. A
repeated cancel on a set already back in the cart answers 200 and changes nothing. A payment that
settles afterwards on the cancelled attempt is recorded (a `completed` payload may reopen a
`cancelled` attempt, as it may an `expired` one) but activates nothing, and staff refund it.
Staff cancellation and the expiry/`DELETE` return to Draft are unchanged.

A payment that arrives after the cancellation is recorded on its attempt but activates nothing
(the event is cancelled, #2533 stage 2, and `activate()` refuses a `cancelled` set). The money is
then a collected payment on a cancelled event, refunded by staff through the existing Billing
Event refund; nothing refunds automatically.

### A2c. The Members App's Pay is refused when the shown total is stale (#3312 stage 2)

A member's cart can change while the page that shows its total is open (another tab, another
family device). The Members App therefore sends the total it showed with Pay —
`expected_amount` on `POST /me/product-sets/:id/save-and-pay` and `POST /me/cart/checkout`
(`checkoutRequestBody()`, `apps/member/src/lib/memberProducts.ts`) — and the server compares it,
never charges it (`api/src/domain/expectedCheckoutAmount.ts`, in cents):

| Where | Check | On mismatch |
|---|---|---|
| Save & Pay, before any write | `commitCharge()` vs `expected_amount` | `409 { error: 'amount_changed', amount }`, nothing written |
| Save & Pay, in the commit transaction | the set row locked (`lockSet()`, the lock every Draft writer takes through `lockDraft()`), `commitCharge()` re-priced inside it and compared with the figure the checkout will charge | the transaction is not started onward: same `409`, the set stays `in_cart`, no Billing Event, no payment request |
| Standalone cart checkout, before the provider call | `cartTotal()` vs `expected_amount` | `409 amount_changed` with the current total; no provider request, no row |

The client reloads the cart and its Summary on that refusal and shows
`membership.cart_error_amount_changed`; tapping Pay again sends the refreshed total. An absent
`expected_amount` is no expectation (the Admin's Save & Pay sends none), and a malformed one is a
`400`. The amount charged is always the server's own figure.

### A3. A payment request is raised

Two routes, same shape:

| | Staff | Member |
|---|---|---|
| Route | `POST /payment-requests` (`api/src/api/payment-requests.ts`) | `POST /me/payment-requests` (`api/src/api/me.ts:1599`) |
| Gate | `requireModuleWrite('PAYMENTS')` | `requireRole('member')`, **3/hour** per Clerk user id |
| `source` | `admin` | `customer` |
| Records who | `created_by` = the staff member's name (#1182; `initiated_by` is frozen history) | `consent_given_at = UTC_TIMESTAMP()` |

Both then do exactly the same thing:

1. **Price the cycle.** `currentMembershipFee(gymId, umId)`
   (`api/src/api/membership-fee-pricing.ts`) → `priceMembershipFeeOn(row, currentCycleDate(row))`.
   A fee of `0` is refused with `400 This membership owes nothing for its current billing
   cycle` — the provider is never called and no row is written. Since #946 this is also how a
   **Pre-paid Duration** is collected: the first of its periods prices at
   `regular x pay_beforehand_periods`, so a brand-new assignment on a Plan with 3 pre-paid
   months asks for `€210` here. Before that ticket it priced at `0` and the request was
   refused, which left a prepaid assignment with no stored card and therefore unbillable for
   ever.
2. **Look up the charge type** — `charge_types` where `code = 'membership_fee'` (a global
   lookup with no `gym_id`, seeded by migration 008). Missing ⇒ `500`.
3. **Call the provider** — `createPaymentRequest()` with the amount in **minor units**
   (`toMinorUnits(fee)`, `api/src/payments/money.ts`) and
   `generatePaymentToken: true`, which is what makes the `completed` webhook carry a
   reusable token for the MIT run.
4. **Insert the `payment_requests` row** — `status = 'pending'`, `amount` the *euro*
   decimal (`fee.toFixed(2)`), a fresh `page_token` (UUID v4) and
   `page_token_expires = now + 10 minutes`.
5. **Answer** `201 { id, checkoutUrl }`, where `checkoutUrl` is
   `${PAYMENT_PAGE_URL}/<locale>/checkout?token=<page_token>` (#1480): the locale is the
   **payer's** — their stored `preferred_locale` (#1039), else the language of their own
   request, else the base locale — never the language of the staff member who raised it.
   `buildCheckoutUrl()` (`api/src/domain/checkoutUrl.ts`) is the one place the URL is
   spelled and `payerCheckoutUrl()` (`api/src/api/checkout-url.ts`) the one place the
   language is decided; the page reads the locale from the path (`apps/payment/js/i18n.js`)
   and `/checkout` without one still renders, in Spanish, for links already in flight.
   The return URLs (`PAYMENT_OK_URL` / `PAYMENT_KO_URL`) stay locale-less (§A4, #1081).

`user_membership_id` is optional on the member route: since #956 (migration 213) a member
holds **one** live Membership Plan, so there is only ever one candidate and the member is
never asked which. The parameter is still accepted — it narrows the read to the row it
names, which keeps a client written against #634 working — and #634's
`409 multiple_active_memberships` is gone with the state that produced it.

### A4. The hosted page

`apps/payment/` is a static app (vanilla JS, nginx, no Node — see `docs/decisions.md` §8)
served at `pay.vdicube.com`. `apps/payment/js/checkout.js` reads the `token` query
parameter and calls the **only** bridge into the API:

`GET /payment-page/token/:token` (`api/src/api/payment-page.ts`, no auth, 20 req/min per IP)

- reads the row `FOR UPDATE` where `page_token = ? AND page_token_expires > UTC_TIMESTAMP()
  AND status = 'pending'`, then **sets `page_token = NULL`** — a single-use token, and the
  only writer that clears the column on a row still `pending`, which is what makes that NULL
  usable as the record that the page was **opened** (§B8, #789);
- returns display fields only: `{ paymentId, purpose, amount, currency, gymName,
  memberName, billingInterval, logoUrl, logoContainsGymName, themeColors, okUrl, koUrl }`.
  No Gymdesk internal id, and `paymentId` is the Monei payment id stored in `provider_ref`.
  `logoUrl` (nullable) and `logoContainsGymName` come from the gym's theme (#488);
  `themeColors` (#489 stage 4, nullable) is a curated subset of `tokens.colors` — page/card
  background, card border, text/muted text, primary button and its text, status error,
  separator, input border/background — not the full tokens blob, since typography and
  `advanced` are not used on this unauthenticated page.
- `purpose` is `membership_fee` or `card_update`, derived from the row's `source` and
  deliberately **not** inferred from `amount` (#788) — a fee of 0 is not payable at all.

The page then renders Monei's `CardInput`, requires the consent checkbox, and calls
`monei.confirmPayment()`; 3DS happens inside Monei. Card data never reaches a Gymdesk
server.

**The page confirms the payment with the API as soon as `confirmPayment()` resolves**
(#2087), whatever status it resolved with: `POST /payment-page/payments/:paymentId/confirm`
(`api/src/api/payment-page.ts`, no auth, 20 req/min per IP, through the same `/payment-page/`
proxy). The API reads the payment **back from MONEI** (`getPaymentStatus()`, `GET
/v1/payments/{id}` with our API key), checks that MONEI's `orderId` is the row's
`provider_order` (409 otherwise) and settles through §A5's `settlePaymentRequest()`. The
request body is never read — the browser's status is a prompt to ask MONEI, never evidence.
The page waits at most 8 s for the answer: `completed` goes to the OK page, `failed` /
`expired` to the KO page, and anything else (`pending`, `502 { status: 'unknown' }` when MONEI
cannot be reached, a timeout) falls back to MONEI's own result, as before. When
`confirmPayment()` returns a 3DS redirect instead, the page leaves and the **Members App's
return page** makes the same call with the `id` MONEI appends to `completeUrl`
(`returnedPaymentId()` in `apps/member/src/lib/paymentReturn.ts`). The webhook stays the
fallback (§A5).

**The return carries no locale** (#1081). `okUrl`/`koUrl` are `PAYMENT_OK_URL` /
`PAYMENT_KO_URL` verbatim (plus `purpose=card_update` where `withPurposeParam()` appends
it), and those are **one deploy-time value for every member of every gym** — so the API
cannot build them per member and they must not name a language: a fixed
`https://members…/es/payment/success` landed an English- or Catalan-speaking member on the
Spanish result page. They point at the locale-less `…/payment/success` and
`…/payment/error`, and the Members App's own middleware is what localizes the landing —
next-intl's locale detection redirects to the `NEXT_LOCALE` cookie's language, then
`Accept-Language`, then `en`, preserving the query string that carries `purpose`. A
signed-in member whose stored `preferred_locale` (#1039) differs is then moved onto it by
`MemberLocalePreference`, which the locale layout mounts over every route including these
two, so the stored preference has the last word. Both pages stay **outside**
`isPublicRoute`: each polls an authenticated route (`/me/payment-requests`,
`/me/payment-method`), so there is nothing to show a visitor with no session, and
sign-in-then-back lands on the locale-less path which redirects again.
`api/src/test/payment-return-locale.unit.test.ts` is the gate — the rule is a property of
`.env.example` and the Members App middleware, and nothing at runtime would notice a locale
creeping back in.

### A4b. The member pays with their saved payment method (#4124)

A member who already has a stored card is not sent to the hosted page to type it again. Before a
Pay in the Members App opens the hosted checkout, the app reads `GET /me/payment-method`: when it
answers `usable_for_payment: true` it asks *Pay {amount} with Visa •••• 4242?* with **Use this
card** and **Use another method**. With no usable method there is no prompt and Pay opens the
hosted checkout as before; "Use another method" does the same.

- **Usable** means the member pays for themselves (#2123: not a member whose family owner pays) and
  their `payment_methods` row holds a token and its sequence id. Card expiry is not stored: an
  expired card is found out by the payment being rejected.
- **The Pay routes are unchanged.** `POST /me/purchase-history/:id/pay`, `POST /me/purchases/:id/pay`,
  `POST /me/payment-requests`, `POST /me/event-payments/:eventId/pay` and the two cart routes below still write (or reuse) the
  Billing Event and its attempt exactly as for the hosted checkout, including the provider payment
  the hosted page would have used. With `payment_choice: 'saved'` in the body,
  `savedMethodChoice()` (`api/src/api/saved-method-payment.ts`) takes that attempt and confirms **the
  same provider payment** with the stored token (`PaymentProvider.confirmWithSavedMethod()`, MONEI's
  `POST /payments/{id}/confirm`) instead of answering the hosted URL. Its page token is spent first,
  under the row lock. One provider payment on one attempt of one event: a retry, a double click or
  a later hosted checkout cannot collect it twice, and no second Billing Event or attempt is
  written.
- **The cart's Pay takes the choice too (stage 2).** `POST /me/product-sets/:id/save-and-pay` and
  `POST /me/cart/checkout` mount the same middleware: the route commits the cart exactly as for the
  hosted checkout (the `expected_amount` check included, A2c, before anything is charged), and
  its attempt is paid with the saved method. A saved card that is rejected or cannot be used
  leaves the cart awaiting payment, where its own Pay offers the hosted checkout; the Members App
  re-reads the cart in that case.
- **It is a customer-present payment, not `executeRecurring()`.** The nightly run's stored-token
  charge is merchant-initiated and has no authentication step. Here the provider may ask for a
  3-D Secure challenge: the answer is then `{ outcome: 'authentication_required', redirectUrl }`,
  the app leaves for that URL and MONEI returns the member to the payment's own `completeUrl`, the
  existing return page, which confirms through `POST /payment-page/payments/:id/confirm` (A4).
- **The outcome is the provider's, settled in the one settle function** (#2087): after the
  confirmation the payment is read back and handed to `settleFromProviderLookup()` (`via:
  'confirm'`). The route answers `paid`, `failed`, `pending` (confirmed, no outcome yet: the webhook
  settles it) or `error` (the provider refused the request or did not answer: nothing is known to
  be collected, the attempt stays pending and the same payment can be paid through the hosted
  checkout).
- **A rejected card leaves the payment payable.** The attempt is `failed`; the purchase or Product
  Set stays pending while the event's 24 hours run (#3865). The next Pay on a purchase raises a new
  hosted attempt on the same Billing Event (`retryPurchaseCheckout()`, behind `chargeGuard()`).
- **The token never leaves the API**: not in a response, a log line, the stored failure message
  (`recordProviderCallError()` redacts it) or the audit log. The member sees brand and last four.
- No saved method with `payment_choice: 'saved'` is `409 saved_method_unavailable`, before the
  route writes anything.

> **To verify on dev with MONEI test cards before relying on it**: that confirming a payment created
> with `generatePaymentToken: true` using a token saved from an earlier payment is accepted, and
> that a card requiring authentication comes back `PENDING` with `nextAction.redirectUrl`. Both are
> the adapter's assumptions (`MoneiProvider.confirmWithSavedMethod()`); the tests stub the provider.

### A5. The webhook settles it

`POST /webhooks/payment` (`api/src/api/webhooks.ts`), mounted in `app.ts` **before**
`express.json()` with `express.raw({ type: '*/*' })` so the HMAC can be verified against the
exact bytes Monei signed. 60 req/min per IP.

**What arrives, and what signs it.** Every payment we create names this route as its
`callbackUrl`, and MONEI posts that callback as the **bare Payment object** (`id`, `orderId`,
`status`, `paymentToken`, …) signed with the **API key** (`MONEI-Signature: t=…,v1=…` over
`timestamp.body`). An account webhook configured in the dashboard is a different shape — an
envelope `{ id, type, objectType, object }` — signed with `MONEI_WEBHOOK_SECRET`.
`verifyAndParseWebhook()` (`payments/providers/monei/webhook.ts`) accepts both and checks the
signature against both keys; until it did, a payment callback was refused or matched no
request, so every payment stayed `pending` whatever its outcome.

**Since #1083 Monei does not call this route directly.** It posts to the isolated payment
app — `PAYMENT_NOTIFICATION_URL` is `https://pay.vdicube.com/webhooks/payment` on dev and
`https://pay-fitness.cordel.tech/webhooks/payment` on pro — and that app's nginx relays the request
here at the API's **internal** address, so the provider needs no public route to the API.
The relay is one `location = /webhooks/payment` block in
`apps/payment/templates/default.conf.template`, and three of its properties are the point
(`decisions.md` #19):

- **It verifies nothing.** The body and Monei's signature header are relayed byte for byte,
  `parseWebhook()` is still the first operation of this route, and `MONEI_WEBHOOK_SECRET`
  never leaves the API. A tampered body is still a 400 from the API, relayed as such.
- **Monei gets the API's own status code.** `proxy_intercept_errors` stays off and the block
  has no `return` and no `error_page`: a blanket 200 loses a confirmation, because Monei
  retries exactly what we report as failed. An unreachable or slow API is a 502/504, which
  is also a retry.
- **The 60/min budget is keyed on the client, not on the relay.** This is the one route that
  sits behind one more proxy than `trust proxy` accounts for, so the key comes from
  `paymentWebhookClientKey()` (`api/src/domain/forwardedClient.ts`), which adds
  `PAYMENT_WEBHOOK_RELAY_HOPS` to `TRUST_PROXY_HOPS`. Keyed on the relay, one gym's payment
  traffic would spend every gym's budget. The setting defaults to `0`, where the key is
  `req.ip` exactly as before #1083; the extra hop is declared per route rather than by
  raising `TRUST_PROXY_HOPS`, because a global raise makes Express trust one more
  caller-supplied `X-Forwarded-For` entry on every route that is still publicly reachable.

Nothing below this paragraph changes with the relay — the route, its branches and its
idempotency are what they were.

**One settle function, four callers** (#2087, #4122). Everything the webhook does after
`parseWebhook()` is `settlePaymentRequest()` in `api/src/api/payment-settlement.ts`, and it is
called by:

- the webhook (`via: 'webhook'`), with the payload exactly as before;
- the hosted page's confirmation (`via: 'confirm'`, §A4) and the cleanup (`via: 'cleanup'`,
  §B8), both through `settleFromProviderLookup()` with the payment the API **read back**.
  A read is judged by MONEI's raw status through `classifyProviderStatus()`
  (`domain/providerPaymentStatus.ts`) instead of the adapter's four-value map, which reads
  `CANCELED`, `REFUNDED`, `PARTIALLY_REFUNDED`, `PAID_OUT` and anything unknown as `failed`
  (`PENDING_PROCESSING` reads `pending` since the November 2026 fix): asking a moment after the card was
  submitted is exactly when an in-flight status is likely. Only `settled` (completed) and
  `unsuccessful` (failed / expired) move a row; in flight, refunded and unknown write nothing.
- staff's **Refresh payment status** (`via: 'refresh'`, #4122): `POST /payments/transactions/:id/refresh-status`
  for one provider Payment Transaction (an attempt of method `provider`, a NULL method included,
  carrying a `provider_ref`; never a refund, cash, card-terminal or waived row), and
  `POST /payments/billing-events/:id/refresh-status` for the event's **latest** transaction when
  it is such a one (`isRefreshableTransaction()` / `refreshableLatestTransactionId()`,
  `domain/paymentStatusRefresh.ts`; the reads report `can_refresh_status` per transaction and
  `refresh_status_transaction_id` on the event details). `refreshPaymentStatus()`
  (`api/src/api/payment-status-refresh.ts`) asks MONEI outside any transaction, refuses an answer
  for another `orderId` (409), settles a definitive answer on an open row through
  `settleFromProviderLookup()` as the confirmation does, and then stores the raw
  `provider_status` when it differs — whatever the row's own `status` (a completed payment MONEI
  now reports `REFUNDED` keeps `completed`) — in a locked transaction audited as an outcome change
  (the staff member is the actor). An unreachable provider is a 502 and writes nothing, so the
  last known status stands. It never creates a transaction and never charges.

Whichever arrives first settles; the others find the row `completed` and skip it. The row is
read **`FOR UPDATE` inside the transaction that settles it** — until #2087 it was read
outside the transaction with no lock, so two deliveries landing together could both pass the
check below and the branch that records a request with no Billing Event wrote two. Every log
line carries `via`.

> **Decisions (2026-10-25, #2087)** — change them here if they turn out wrong:
> - The page confirms after **every** `confirmPayment()` result, not only `SUCCEEDED`, so a
>   failure is recorded at once too.
> - One public confirm route serves the hosted page and the Members App's 3DS return page.
> - The confirm route answers a row already `completed` or `failed` from our row, without
>   asking MONEI again.
> - No migration and no stored "confirmed via" column: `via` is a log field.

- `parseWebhook()` verifies the HMAC as its **first** operation
  (`api/src/payments/providers/monei/webhook.ts`: `HMAC-SHA256` over `${t}.${rawBody}`,
  compared with `crypto.timingSafeEqual`). Invalid ⇒ `400`, **no DB query at all**.
- This is a MONEI Connect *partner-account* webhook, so the body is an event envelope
  (`{ id, type, objectType, objectId, accountId, object }`). A non-`charge` `objectType` is
  acked by returning `orderId: ''`, which matches no row.
- Status mapping: `SUCCEEDED → completed`, `FAILED → failed`, `EXPIRED → expired`,
  `PENDING`/`PROCESSING`/`AUTHORIZED` → `pending`, anything unknown → `failed`.
- `GET /webhooks/payment` answers `200 { ok: true }` unauthenticated, because Monei's
  dashboard preflights a new webhook URL with a GET and rejects a non-2xx.

The row is found by `provider_order = payload.orderId`. No row ⇒ `200` and a warning.
Then the row must be **processable**, which since #789 is two cases, not one:

```ts
pr.status === 'pending' || (pr.status === 'expired' && payload.status === 'completed')
```

Anything else is skipped as already processed, and that skip is what makes the handler
idempotent under Monei's retries — an already-`completed` row is *always* skipped, so nothing
may widen it further. The second clause is deliberately narrow: the provider is the source of
truth about money, so a `completed` payload is allowed to reopen a row cleanup had written
off (logged as `Payment webhook: completing a request cleanup had already expired`), while a
`failed` or `expired` payload never revives a terminal row.

That clause is the **backstop**, not the normal path. The primary fix is that cleanup no
longer expires a request the member is still paying through at all — §B8.

Then, by branch:

| Branch | What it writes |
|---|---|
| `completed` **and** `source = 'card_update'` — and, for a card verification only, MONEI's `AUTHORIZED` (a zero-amount `VERIF` captures nothing, so an approved one never reads `SUCCEEDED`; `isApprovedCardVerification()`) | the request → `completed`, and the `payment_methods` upsert. **Nothing else**: no Billing Event, no `next_billing_date`, no dunning reset (#788 — replacing a card is not paying) |
| `completed` | the five writes below, in one transaction |
| `failed` / `expired` | `payment_requests.status` and `provider_ref` only — and only on a row still `pending`, since a terminal row is never revived by a non-`completed` payload |
| `pending` | **nothing** — an intermediate status must not flip the row, or the guard above would strand it before the real outcome arrives |

The `completed` transaction (`payment-settlement.ts`, the `completed` branch):

1. `payment_requests` → `status = 'completed'`, `provider_ref`, `completed_at`;
2. a `payment_recorded` Billing Event (`source = 'provider'`, `created_by` = `System`) carrying
   the request's own `amount` and `charge_type_id`;
3. `payment_requests.billing_event_id` ← that insert's `insertId`
   (read off the query result, *not* off `rows` — the defect #635 stage 3 fixed, which
   rolled back every real completion);
4. **only when `paymentToken` *and* `sequenceId` are present**: the `payment_methods`
   upsert (`ON DUPLICATE KEY UPDATE` on `(gym_id, member_id, provider)`, stamping
   `updated_at`).

**A first Members App payment opens the payer's recurring sequence (#4437).** MONEI returns a
`sequenceId` only for the first payment of a sequence, so every hosted checkout the member starts
in the Members App (`POST /me/payment-requests`, the Product Set Pay, `POST /me/cart/checkout`, a
one-time purchase, a handed-off or retried purchase, a Billing Event's Pay now) asks
`checkoutStartsRecurringSequence()` (`api/src/api/checkout-tokenisation.ts`, over
`domain/checkoutTokenisation.ts`): when the request's channel is `members_app` and the payer (the
member the completed request stores the card on) holds no `payment_methods` row with both a token
and a sequence id, `createPaymentRequest()` is sent `startRecurringSequence: true` and MONEI is asked
for `sequence: { type: 'recurring' }` beside `generatePaymentToken: true`. It is still the cart's one
real payment — no verification, no extra charge. A payer who already holds both opens no new
sequence, and every later recurring charge is `executeRecurring()` with the stored pair, unchanged.
The completion stores the pair (step 4) on a `product_purchase` request too, which until then stored
none; a completion that carried no token, settled first (the confirm route's read-back can win the
race), has the card stored from a later delivery that carries both, only while the payer still holds
no complete credentials, so a replayed old delivery never overwrites a newer card. The card
verification banner (#788) is unchanged and keeps its own sequence. Decisions taken: a staff-raised
hosted link opens no sequence (its page promises no recurring charge; only the Members App's consent,
#4426, authorises one).

Nothing stamps a billing date (#1325 PR 3c retired `next_billing_date` with #790's
`stampFirstNextBillingDate()`): the schedule is the ProductSet's persisted events, generated
from today onwards when the version is activated (step 6 below), so a back-dated assignment
is never charged the cycles that went by before it paid — which is what #790 protected.

> **Decisions (2026-09-27, #790)** — change them here if they turn out wrong:
> - **(a1) write-off.** The first payment covers every cycle that elapsed between a
>   back-dated `starts_at` and today. Those cycles are written off: nothing further is
>   owed, no catch-up charge, and no `adjustment` Billing Event records them.
> - **No confirm flag.** Back-dating `starts_at` stays allowed on all three insert paths,
>   with no "are you sure" step (#790 option (c) is out of scope) — the fix is in what the
>   webhook derives from `starts_at`, not in `starts_at` itself.
> - **A pause is not a debt.** Any transition back to `active` (Reactivate, or a status
>   flip through `PUT /user-memberships/:id`) whose `next_billing_date <= UTC_DATE()` walks
>   it forward, along its own schedule, to the first boundary strictly after today — the
>   cycles missed while paused are not collected (see "Assigned Plan status model").

> The other defect that lived in this step is closed too. **#789**: `POST /billing/cleanup` used to expire
> a request the member was still paying through, after which the guard above skipped the
> completed webhook as "already processed" and the charge was lost. Cleanup now keeps an
> opened request `pending` for hours — §B8.

**A paid event closes its other attempts.** Each Pay now raises a new attempt on the same
initial Billing Event, so when one completes, the webhook's `completed` branches (the fee and
the product purchase) mark every other `pending` attempt on that event `expired` and clear its
`page_token` (`closeSiblingAttempts()`, in the transaction that completes the paid one).
Otherwise the abandoned attempts kept My Products showing *You have a pending payment* with a
Pay now for a settled cycle. An expired attempt still accepts a later `completed` webhook
(#789), so this can never lose money that was in fact taken.

**Staff Pay now with Automated (#4167).** Pay now on a Failed, Pending payment, Scheduled or
Overdue Billing Event can charge the payer's stored MONEI token at once (`method: 'monei'`,
`payNowAutomated()` in `api/src/api/billing-event-pay-now.ts`). It is an MIT on the existing
event, the nightly run's own shape: under the event's row lock the eligibility, the payer's
credentials (token **and** sequence id, the Family Owner's for a family obligation; else
`409 monei_token_missing`) and `chargeGuard()` are re-checked, never-opened hosted links are
expired, and a `pending` attempt (`source = 'admin'`, `method = 'provider'`, snapshot `monei`) is
written; `executeRecurring()` is then called outside any transaction, and its answer is recorded
under the lock again: settled → `completed`, the event closed as paid (`closeAsPaid()`) or the
Pending Payment set activated; declined → `failed`; in flight or no answer → left `pending`
(an unknown outcome) for the webhook, which settles it by `provider_order` as any other charge.
A second or concurrent submission meets that pending attempt and is refused
(`409 payment_unresolved`), so the payer is never charged twice. The GET reports the payer's
effective Default Payment Method (`default_method`, NULL = Automated) and whether Automated is
available; neither the token nor the sequence id ever leaves the API. Decisions taken: Automated
availability follows the credentials only (the default never disables it), and the modal never
preselects an unavailable default.

### A6. What is visible afterwards

| Surface | Route |
|---|---|
| Member's payment history | `GET /me/payment-requests` — excludes `source = 'card_update'`; a `product_purchase` row **is** listed (it is money), and the page's "finish your payment" prompt is what filters it out (#1121 stage 2) |
| Member's ledger and receipts | `GET /me/billing-events`, `GET /me/receipts/:billingEventId` — since #4645 stage 3 the events whose **recorded payer** is the caller (`billingEventReadSql()`), plus, for a Viewer, the Family Owner's **paid** strictly after their open grant started. The payment date is the completed payment's `payment_requests.completed_at` (`billingEventPaidAtSql()`), never `billing_events.created_at`; an owner's event with no completed payment (pending, scheduled, failed) has none, so a Viewer does not see it. Decisions taken: refunds do not move the date; a legacy completed attempt with no `completed_at` reads as unpaid for the Viewer (fail closed) |
| Member's plan, fee and upcoming charges | `GET /me/membership` (`me.ts:1384`) — `membership_fee` and `upcoming_payments` are both computed through `resolveMembershipFee()`, never read from a column |
| Member's own forecast of future billing events | `GET /me/billing-event-forecast` (#1123) — `assignedPlanBillingForecast()` scoped to the caller, so it is the **same** projection the staff see on the Assigned Plan card (#924 stage 4). The Payments card's *Next Payment* is its first group and *Forecast Billing Events* the rest, which is why neither can quote a total the nightly run will not charge |
| Staff transaction list / detail | `GET /payment-requests`, `GET /payment-requests/:id` — both exclude `card_update` |
| Staff ledger | `GET /payments/billing-events` |
| Members list badge | `GET /members` → `payment_status`, the status of the member's latest transaction that is neither `card_update` nor `product_purchase`, following `user_membership_members` so a family plan's covered members inherit the owner's (`api/src/api/members.ts:112-120`). The column is about the **membership fee**: a member halfway through buying a locker is not a member owing their fee |

---

## B. Recurring charge (MIT)

### B1. Trigger

`.github/workflows/billing-run.yml` fires `POST /billing/run` twice a day — `0 6 * * *` and
`0 10 * * *` UTC, the second being #781's safety net for a schedule GitHub dropped — then
`POST /billing/cleanup` (with `if: ${{ !cancelled() && steps.config.outcome == 'success' }}`,
so cleanup runs even when the charge step went red, but not when there is no API to call),
and since #900 `POST /promotion-lifecycle/run` under the same condition. That third step is
not a payments concern — it moves an `active` Promotion whose End Date has passed to
`expired` (`api/src/domain/promotionLifecycle.ts`) and charges nothing — but it rides this
workflow, and therefore this workflow's secret, rather than adding a third internal secret
to provision and rotate.

- Auth is `checkInternalSecret()`: the `X-Internal-Secret` header against
  `INTERNAL_JOBS_SECRET`. Both halves come from the same GitHub environment: the
  workflow sends its secret, and `deploy.yml` writes the same secret into the API's
  quadlet (it refuses to deploy while it is empty). Until 2026-09-27 neither side had it,
  so every scheduled run answered `401` and no recurring charge ran on `dev`.
- **The call arrives through the admin app** (#1086). `vars.API_BASE_URL` is the admin
  app's relay prefix — `https://admin.vdicube.com/api/internal` on `dev`,
  `https://fitness.cordel.tech/api/internal` on `pro` — so the workflows still call
  `$API_BASE_URL/billing/run` unchanged while GitHub's runners no longer need a public
  API. `apps/admin/src/app/api/internal/[...path]/route.ts` forwards the POST to
  `CORDEL_FITNESS_API_URL` and hands back the API's own status and body byte for byte,
  so every check in `billing-run.yml` still reads what the API said. Three statuses are
  the relay's own rather than the API's: `404` (a path outside its allowlist of these four),
  `502`/`504` (it could not reach the API, or the API outlived
  `INTERNAL_RUN_RELAY_TIMEOUT_MS`, default 660 000 ms) and `500` (no API URL configured).
  It authenticates nothing — `INTERNAL_JOBS_SECRET` never leaves the API and
  `checkInternalSecret()` still answers the `401`. The one thing that changes on this side
  is the limiter's **key**, below. Full rules and the gate:
  `docs/architecture.md` → *Internal run auth*.
- There is **no** network-layer restriction: `/billing/*` and `/recurring-bookings/*` both
  are reached directly through Traefik with no IP restriction (#783; the nginx allowlist that was meant to sit in front never ran, as there is no nginx on corback). What stands in for one is
  a per-route rate limiter mounted in `api/src/app.ts` ahead of both internal routers
  (`internalRunLimiter`, config in `api/src/domain/internalRunRateLimit.ts`): per client IP,
  `INTERNAL_RUN_RATE_LIMIT_MAX` (default 10) failed attempts per
  `INTERNAL_RUN_RATE_LIMIT_WINDOW_MINUTES` (default 15), one budget shared by
  `/billing/run`, `/billing/cleanup`, `/recurring-bookings/run` and `/promotion-lifecycle/run`.
  **Only a 401 spends it**,
  so a caller holding the secret — both of #781's daily attempts, and a run the guard
  answers `429 in_progress` or `200 already_completed_today` — never does. Once spent,
  every call from that address is `429` until the window ends, the right secret included.
  Since #1086 the key is the **client** address rather than the request's peer, through
  `internalRunClientKey()` (`api/src/domain/forwardedClient.ts`, adding
  `INTERNAL_RUN_RELAY_HOPS` to `TRUST_PROXY_HOPS`): the relay forwards the
  `X-Forwarded-For` it was called with, and keyed on the relay itself ten wrong guesses
  from anywhere would answer the nightly run `429` for the rest of the window. The setting
  defaults to `0`, where the key is `req.ip` exactly as before, and the hop is declared per
  route rather than by raising `TRUST_PROXY_HOPS` for #1083's reason.
- **Which environment** (#784). The job runs in `${{ inputs.environment || 'dev' }}`: a
  manual `workflow_dispatch` picks `dev` or `production` (default `dev`), and a scheduled
  run, which has no inputs, takes the literal on that line — `dev` until the `production`
  GitHub environment exists, then `production`. That line, marked
  `# #784: switch to 'production' once the environment exists`, is the only thing that
  changes, in `billing-run.yml` and `recurring-booking-run.yml` alike. The environment
  supplies both halves of the call: the secret (`INTERNAL_JOBS_SECRET`,
  `INTERNAL_JOBS_SECRET`) and the host, the environment **variable**
  `vars.API_BASE_URL`. A first step checks the host is set and goes red with an explicit
  error if not; there is no hardcoded fallback. The deploy workflows take the same input
  (a push to `main` deploys to `dev`); the owner's steps are in
  [go-to-production.md §1](go-to-production.md#1-environment-and-secrets).

> **Decisions (2026-09-27, #784)** — change them here if they turn out wrong:
> - The workflow changes land first, against `dev`, with nothing changing behaviour; the
>   switch to `production` is one line per scheduled workflow, made after the environment
>   exists with its secrets (a workflow pointed at a missing environment runs with empty
>   secrets and answers `401`).
> - Once `production` exists the schedules target **`production` only**, and `dev` keeps
>   manual dispatch. A nightly charge against Monei test keys proves nothing a manual run
>   doesn't, and a red `dev` run at night trains people to ignore the email that means a
>   member wasn't charged (#778).
> - `ci.yml` stays on `dev`: CI needs no production secret.
> - `API_BASE_URL` is an environment **variable**, not a secret: a hostname is not a
>   credential, and seeing it in the run log is how a run that hit the wrong API is
>   diagnosed.
> - A manual run defaults to `dev`, so a dispatch nobody thought about never charges real
>   members.

> **Decisions (2026-09-27, #783)** — change them here if they turn out wrong:
> - Option B: the GitHub Actions IP allowlist on `location /billing/` is **removed rather
>   than automated**. It guarded nothing the secret does not, covered only one of the two
>   internal endpoints (`/recurring-bookings/` never had it) and decayed by hand, since
>   GitHub's ranges move and the refresh was a manual `scp`.
> - It is replaced by a per-route limiter so the secret cannot be ground at the global
>   500/15 min budget. Only failed-secret (401) responses count, so the legitimate
>   workflow can never lock itself out.
> - `INTERNAL_JOBS_SECRET` are rotated at
>   launch (`docs/go-to-production.md` §1), since the old value was only ever reachable from
>   GitHub's ranges and is now reachable from anywhere.
> - A PCI/QSA argument for restricting these routes at the network layer, if one ever
>   arises, reopens this.

### B2. The run guard

One **completed** run per UTC date, not "N hours since the last start" (#780).
`claimRun()`/`finishRun()` (`api/src/infra/run-log.ts`) with the decision in
`evaluateRunGuard()` (`api/src/domain/runGuard.ts`, pure, unit-tested):

| Situation | Answer |
|---|---|
| a run for today's `run_date` already reached `completed` | `200 { skipped_reason: 'already_completed_today', run_date, …zeroed counters }` — a green no-op, **never 429** |
| a row is `in_progress` and younger than `STALE_RUN_MINUTES` (30) | `429` |
| a row is `in_progress` and older | taken over; the stale row is closed as `failed` |
| a run started today and crashed | blocks nothing — the route's `catch` closes it `failed` |

The field is `skipped_reason`, never `skipped`, because the recurring booking run already
reports a numeric `skipped` counter. A new run status goes in **two** places: `RunLogStatus`
in `domain/runGuard.ts` and `chk_<table>_status` (migration 193).

### B3. Selection (#1325 PR 3)

The run is `executeDueScheduledEvents()` (`api/src/api/scheduled-event-execution.ts`) and
nothing else. It reads **no** `user_memberships` row: every committed assignment is a
ProductSet version whose obligations were persisted as Billing Events when it was committed
(`materialiseScheduledEvents()`), so the schedule *is* the ledger.

```sql
SELECT be.id, be.gym_id, be.product_set_id, be.member_id, be.amount, pm.payment_token, pm.sequence_id, pm.provider
  FROM billing_events be
  LEFT JOIN payment_methods pm ON pm.member_id = be.member_id AND pm.gym_id = be.gym_id
 WHERE be.status IN ('scheduled', 'failed', 'overdue')
   AND be.event_type IN ('charge_created', 'failed_billing')
   AND be.billing_date <= <today>
```

(#3816 stage 2 replaced the active-set join and the `is_scheduled` test with the persisted
status; stage 6, migration 531, dropped `is_scheduled`. Whether an obligation is still on its
schedule is now `onScheduleSql()`: a `charge_created` row with a billing date and no `billing_run` attempt.)

Only an **Active** set's events are executed (a Draft or a Pending Payment version bills
nothing), and a `failed_billing` event is selected again for its retry. The stored card is a
LEFT JOIN: an event with no card is not skipped silently — since #3597 it is marked Failed
(`failed_billing`, no payment row), which no longer blocks the member's cart (#3846: neither
editing, reviewing nor committing it) and puts it in the
failed-payments queue until a card or a manual payment resolves it.

Before the loop the run resolves `charge_types.code = 'membership_fee'` and **fails the
whole run** (`500`, log row closed as `failed`) if it is missing — since migration 195 made
`payment_requests.charge_type_id` nullable, that lookup is the only thing left standing
between a broken install and charges recorded with no charge type.

### B4. Pricing

**Nothing is priced at run time.** The event's persisted `amount` is what the provider is
asked for (`toMinorUnits()` at the boundary). The amount was computed when the version was
committed, by the same engine every screen reads — `computeBillingSimulation()` over the
version's own frozen rows (`loadProductSetSimulationAssignment()`), which prices the
Membership Fee through `resolveMembershipFee()` (`api/src/domain/billingSimulation.ts`), the
**one** implementation of "what does the Membership Fee cost on this date", shared with the
Billing Simulation, `GET /me/membership` and every staff screen — and persisted with its
`billing_event_lines`. So what the run charges cannot drift from what the member was shown,
and a change of configuration has to **replace** the event before it is due
(`replaceFutureScheduledEvents()`), never re-price it afterwards.

Everything the resolver decides — the Billing & Duration cycle (#1130), the Pre-paid
Duration charged on the first of its periods (#946), an applied Promotion's Membership Fee
Benefit, the Personal Membership Fee Benefit — is therefore in the persisted amount, and a
zero amount is a cycle the contract waives.

**A non-renewing contract ends after one cycle (#3726, migration 513).** An assignment frozen from
a Plan with Auto Renew = No after #3726 carries `plan_snapshots.ends_after_cycle = 1`; its contract
ends on `planDurationContractEnd()`'s day (Free + Paid + Bonus periods of its own cadence, counted
from the fee's own anchor — the first schedule date of a plan joining a running schedule — or one
period when nothing is configured; the Pre-paid Duration is part of Paid, never added). The engine
stops the plan's own streams (Membership Fee, included Products, Session Benefits) on it, so
`materialiseScheduledEvents()` persists no obligation after it and the nightly run charges none; an
ad-hoc recurring Product line keeps its own end. Nothing is stored beyond the flag: the date is
derived, so a Draft whose start moves keeps an end that moves with it. A snapshot frozen before
#3726 holds 0 and keeps billing its regular fee after the cycle (#1130 answer C). The assignment's
stored status is not moved on the end date (no sweep); its billing simply has no further
obligation.

**Where a non-renewing cycle is counted from (#3774).** `durationCountStart()`
(`domain/billingSimulation.ts`) is the one rule, read by the engine's fee resolver, its contract
end (`assignmentContractEnd()`), the Assigned Plan's Membership Fee Simulation and its Billing
Event Simulation. A plan billed from its own start counts from `starts_at`. A non-renewing plan on
a plain Monthly cadence joining its schedule mid-month before the 15th (#3024's cutoff) counts
from the schedule date on or before its start, so the enrollment month (the prorated stretch) is
the first benefit period and the cycle ends one period earlier: Bonus 3 joined 2 December bills 2
December, 1 January and 1 February and nothing on 1 March. The stretch is that first period
prorated; a Pre-paid Duration starting with it collects the prorated first period plus the other
pre-paid periods whole. Joined on or after the 15th, on another cadence, or renewing, the count
starts at the first schedule date (#2125 M5c, unchanged). Nothing is stored or rewritten.

**Membership Fee scope (#2834).** A plan snapshot's `membership_fee_scope` decides how many
fees a cycle owes: `per_family` (the default) one per assignment, `per_member` one per
beneficiary of that snapshot (`plan_snapshot_beneficiaries`, never fewer than one). The engine
multiplies the Membership Fee line by that count (`membershipFeeUnits`) after
`resolveMembershipFee()` has priced one fee, so every discount, Promotion and Billing & Duration
rule applies to each fee alike; no other path multiplies it.
Displays (stage 2) quote one fee each: the Assigned Plan card draws one fee row per fee owed
(*Family* for `per_family`, one per beneficiary for `per_member`), and the Members App names the
scope and the count beside one fee's price; neither multiplies anything.

**A Direct Discount per Membership Fee line (#2945, migration 429).** On a `per_member` snapshot
each beneficiary row may carry its own fee discount (since #4338 the pair
`fee_direct_adjustment_action` / `_value`; #4338 stage 3 dropped `fee_direct_discount_percent`):
NULL (every row before the ticket) follows the assignment's Personal Membership Fee Benefit (#772), a percentage replaces it
for that one fee, and `0` is no discount. `domain/feeMemberDiscounts.ts` is the rule; the engine's
Membership Fee line then prices each fee unit with its own benefit (`unitAmounts`) and charges
their sum, so a governing Promotion and the plan's durations apply to every fee as before and only
the last, personal step differs. With no own discount the line is the pre-#2945 arithmetic to the
cent. The value is written by `PUT /user-memberships/:id/fee-benefit` with `member_adjustments`
(#4338; the retired `member_discounts` is a 400) (a Draft directly, a running plan through a new version like every other edit) and is copied with
the beneficiary row when a snapshot is copied. A `per_family` plan has one fee and keeps the
shared benefit alone.

**The Direct Adjustment of a plan line and of the Membership Fee (#4338 stage 1, migration 565).**
A plan line's percentage became the five-action Direct Adjustment #4339 gave Product lines
(`domain/lineDirectAdjustment.ts`): none, Waive, % Discount, Fixed Discount, Fixed Price, stored as
`direct_adjustment_action` / `direct_adjustment_value` on the plan snapshot lines and the catalogue
lines a plan freezes from. Decisions taken (each recorded on the PR):

- **Stack vs lowest wins.** % Discount and Fixed Discount stack after the line's Benefit treatment
  and every covering Promotion grant (the old order, so an existing percentage bills to the cent as
  before); Fixed Price and Waive price the line only when lower than what the treatment and
  Promotions give, and then the Billing Event line records only that adjustment.
- **Amounts.** A fixed amount is VAT-inclusive and per unit; the engine loaders convert it to the
  line's stored basis at the Product's own tax rate (`planLineAdjustmentFromRow()`), and it is per
  billing period, prorated with the rest of a prorated first stretch.
- **The Membership Fee.** Its adjustment is the Personal Membership Fee Benefit (#772), widened to the
  five actions and still without an end date. A fixed amount is per fee period: a pre-paid lump is
  priced period by period, so a Fixed Price of 30 on a 3-period lump charges 90. Its amount is in the
  agreed fee's own figure. A `per_member` fee row takes its own pair
  (`fee_direct_adjustment_action` / `_value`, `member_adjustments`). The Billing Event line keeps the
  `personal_fee_benefit` reason code, with the fee's action and value beside it.
- **Who.** Only a Gym Manager (role `admin`, a superadmin) may change an adjustment; a section or fee
  save that names the stored value, or none, is accepted from anyone who may write the plan, so Front
  Desk can still save quantities.
- **What a reason prints (#4563, migration 579).** A manual adjustment reads `Manual adjustment: Waive`,
  `… 10% discount`, `… 10,00 € fixed discount`, `… Fixed price 25,00 €` in the Admin's Billing Event
  details and cart summary and in the Members App's Summary and past payments. The figure is the
  VAT-inclusive amount per unit staff typed: the reason's `value` stays the engine's figure (the net
  basis for a Product stored VAT-exclusive) and `billing_event_line_reasons.gross_value` stores the typed
  one, carried from `adjustmentInStoredBasis()` through `directAdjustmentReason()`. Display only; nothing
  is priced from it. A reason persisted before migration 579 has no figure and reads its type alone.

### B4b. When obligations fall: the billing calendar (#2125 M5c)

Decided by Oscar on 2026-11-11 (Option B on #2125). A schedule is anchored on its
cadence's calendar grid, never on a start date: **monthly** on the 1st, **every 4 weeks**
on the 28-day grid anchored on Monday 2026-11-02, **weekly** on Mondays, **yearly** on the
obligation's own anniversary (any other stored cadence keeps its own date too).
`calendarAnchorOnOrBefore()` (`api/src/domain/calendarSchedule.ts`) is the one rule, applied
by `ensureSchedule()` and `allocateSchedule()` to every new schedule.

- **A plan starting off the grid** (`alignTo`, #2125 stage 8's mechanism) is charged, on its
  start date, the stretch to the next grid date prorated by the existing proration rule
  (`prorate()`: monthly price ÷ the days of its start month × days, #3280) **plus its whole Pre-paid Duration**; its Billing &
  Duration (free, pre-paid, paid, bonus) is counted from that next grid date, so the stretch
  consumes no period, and regular billing starts on the grid. A plan starting on a grid date
  is not prorated. Example: €31/month, 3 pre-paid, starting 17 Nov → €14.47 (14 of 30 days)
  + €93 on 17 Nov, nothing on 1 Dec, 1 Jan or 1 Feb, €31 from 1 Mar.
- **A plan added beside another plan follows its own cadence's calendar** (#3280). The plan's
  schedule is chosen by `allocatePlanSchedule()` (`api/product-set-configuration.ts`): the owner's
  `plan` schedule, or any other schedule of the same cadence, is joined only when it bills on that
  cadence's calendar (`billsOnOwnCalendar()`); a plan schedule opened on its start date before the
  calendar (the 7th) is not joined, and the new plan opens a schedule of its own on the grid. Its
  included Products on the plan's cadence bill on that plan's schedule, those on another cadence on
  their own calendar (the 28-day grid for 4-weekly). The established plan, its schedule and its
  Billing Events are not moved. A version re-snapshotting the plan it already holds keeps its
  schedule.
- **A monthly recurring Product's first stretch** (#3279) is prorated over the actual length of
  the month its own start date falls in (`prorate(…, { calendarMonth: true })`, passed only by
  `buildServiceStream()`): started 23 Nov 2026 → 8 of 30 days, 21 Feb 2026 → 8 of 28, 21 Feb
  2024 → 9 of 29. Since #3280 the plan's own fee above and a Product the plan includes divide by
  the same month length; weekly (7), 4-weekly (28) and yearly (never prorated) are unchanged.
- **A recurring Product added beside a plan that starts later** (#3167) starts today unless staff
  choose another date (#4861), on its own:
  the line's `starts_at` is today and the plan keeps its start date. Its first stretch (prorated
  to the next date of the schedule it joins, a whole year for a yearly Product) is due now, so the
  first version's initial payment carries it, dated today, and the plan's first cycle waits for its
  own date (#4696); the
  schedule's later dates are scheduled obligations, and the stretch already paid is never
  generated again. Example: plan from 15 Dec, €31/month Product added 22 Nov → €9 for 22–30 Nov
  today, €31 on 1 Dec, the plan's first cycle on 15 Dec.
- **Existing schedules** are moved by `npm run schedules:realign`
  (`api/src/api/schedule-realignment.ts`, dry run unless `--execute`, one transaction per
  chain, run from the VPS as `node dist/scripts/realign-billing-schedules.js`): each
  off-grid anchor moves to the grid date on or before it, its future obligations with no
  `payment_requests` row are deleted and regenerated from the Active version by
  `materialiseScheduledEvents()`, and a future obligation that already has an attempt is
  **kept and listed**. No transition proration, credit or refund; past events, attempts and
  receipts are untouched; a second run changes nothing.
- **One schedule per cadence in a chain** (#2125 M5c-2, Oscar's §7). Two schedules of one
  chain are the same schedule when they have the same cadence and, for a grid cadence, any
  anchor (a yearly one only on the same anniversary): `domain/scheduleConsolidation.ts`.
  The same script folds them into one (`consolidateChainSchedules()`), into the `plan`
  schedule when the group holds it, else the oldest. Every snapshot line moves to it; each
  event of the merged schedule is **moved** unchanged when the target has none for its
  period, **regenerated** once when both are untouched future obligations (both deleted, the
  generator writes the date again with the lines of both), and **kept** on its own schedule
  and listed when either has history (past, attempted, paid) — never merged, deleted or
  duplicated. A merged schedule is deleted once no event references it. Going forward, a
  plan added to a chain that already bills a schedule of the plan's cadence adopts that
  schedule when it bills on the cadence's calendar (`allocatePlanSchedule()`, #3280) instead
  of opening a second one.
- **A schedule is the owner's** (#2125 M5c-3, migration 396). `product_set_schedules`
  carries `owner_member_id` and is unique on `(owner_member_id, schedule_key)`; every reader
  finds a Product Set's schedules through its owner (`scheduleOwnerOfSetSql()`,
  `domain/scheduleOwner.ts`), so an owner who starts a new chain (possible only once their
  previous chain has no Active or in-flight version) bills on the schedule they already had
  when it is the same schedule. When it is not (another cadence, another yearly
  anniversary), `ensureSchedule()` re-keys the old one `<key>-<id>`, untouched, and opens a
  new one. Since M5d-2 (migration 400) `product_sets.root_product_set_id` is dropped and the
  schedule records the Product Set that *opened* it (`opened_by_product_set_id`, backfilled
  from the old root): the two writers that move a first Product Set's schedule (its start
  date, its cadence) move only one that set opened, so a later Product Set never moves a
  schedule an earlier one opened, and `ensureSchedule()`'s "same chain" test is an opener in
  the set's `previous_product_set_id` history. The migration moves no event or
  anchor; it re-keys an owner's duplicate keys (the live chain's keeps the key). The realign
  script now runs per owner and consolidates schedules of one identity across the owner's
  chains with the M5c-2 rules.
- **Done since**: the `product_sets` version columns (`version` in M5d-1, `root_product_set_id` in M5d-2).
- **Known gap**: the per-date pricers (`priceMembershipFeeOn()`, used by My Membership's
  current fee) still count Billing & Duration from the plan's own start, so for an aligned
  plan with a configured duration they may show a different period status than the
  persisted obligations, which are the engine's.

### B5. Outcomes

Per due event, under the event's row lock, exactly one of these:

| Outcome | Provider called | `billing_events` | `payment_requests` |
|---|---|---|---|
| **Refused by the charge guard** (an earlier attempt settled, is in flight, has an unknown outcome or was refunded) | no | untouched | untouched; logged for reconciliation |
| **The next retry is not due**, none is left (#4906, B6), or staff or a payment link already attempted it today | no | untouched | untouched |
| **Waived** (`amount = 0`) | no | `status = 'waived'`, `event_type = 'waived_billing'` | one `completed` row, `method 'waive'` |
| **No stored card** (payer on Automated) | no | **Failed** (#3597): `status = 'failed'`, `event_type = 'failed_billing'`; one already Failed is left untouched (skipped). It uses up no retry (#4906) and is charged by a later run once a card is stored | nothing written — both payment status fields stay NULL |
| **The event has no payment method** (`billing_events.payment_method` is NULL, #4904; a non-zero amount) | no | **Failed**, exactly as with no stored card; one already Failed or Overdue is left untouched (skipped). The payer's default is never used in its place | nothing written — both payment status fields stay NULL |
| **The event's payment method is not Automated** (`billing_events.payment_method`, #4904, is `members_app`, `cash` or `card`; a non-zero amount) | no | **Overdue** (#3566): `overdue_at` set once (the event keeps its type, `charge_created` or `failed_billing`, and its persisted status reads `overdue`), for staff or a payment link to collect. Decided after the charge guard, so an event with a pending or unknown attempt is left alone, and before the retry schedule, since marking is not an attempt | nothing written — both payment status fields stay NULL |
| **Success** | yes | `status = 'paid'`, `event_type = 'recurring_payment'` | the attempt row, written **before** the call, closed `completed` with the raw `provider_status` (NULL when the answer named none, #3289) |
| **Rejected** | yes, declined | `event_type = 'failed_billing'` | the attempt closed `failed`, with `failure_code`/`failure_message` and the raw status |
| **In flight** (`PENDING_PROCESSING`, …) | yes | unchanged | the attempt stays `pending` with the raw status — the webhook settles it |
| **Provider error** (threw / never answered) | attempted | unchanged | the attempt stays `pending` with **no** provider status: an unknown outcome, never a failure |

**Counting (#3597).** Every status transition above (Overdue, Failed, waived, paid, an attempt left
in flight) counts as an updated item; only an event left as it was (refused by the guard, next
retry not due, no retries left, already Overdue, already Failed with no card) counts as
`skipped`. The run answers `skipped` and stores it in `billing_run_log.skipped` (migration 501),
and the Job Runs page reads Updated Items as `processed - skipped` (`jobRunMetrics()`).

**Selection (#3816 stage 2).** The run selects by the persisted status: `billing_events.status` in
`scheduled`, `failed` or `overdue`, an obligation type (`charge_created`, `failed_billing`) and
`billing_date <= today` (`billingRunSelectionSql()`), with **no** Product Set status join, so a due
obligation of a superseded set (a plan changed or retired after its date) is still collected; a
`pending`, `paid`, `waived` or `cancelled` event is never selected. Before selecting, the scope's
stored statuses are re-derived (`syncDueObligationStatuses()`) and each event's again under its row
lock, and every transition the run makes writes its status explicitly (`pending` when an attempt
starts, then `paid` / `failed`; `waived`; `overdue`; `failed` with no card). An expired attempt on a
`scheduled` or `failed` obligation does not stop a retry; `chargeGuard()` and the cadence still do.
A failed initial checkout event (`payment_recorded`) is its checkout's, never the run's.

A cancelled event is never selected (#3566). When the run does attempt a charge (or a waiver) on an
Overdue event — its payer moved back to Automated — it clears `overdue_at`.

**Persisted status (#3816 stage 1).** Each outcome above also lands on `billing_events.status`
(migration 524): an attempt taken → `pending`, Success → `paid`, Rejected → `failed`, Provider
error and In flight → `pending`, Waived → `waived`, Overdue → `overdue`, No stored card →
`failed`. The rule is `domain/billingEventPersistedStatus.ts` (cancelled, then a completed waive or
`waived_billing`, a completed attempt, a pending attempt, on its schedule (`onScheduleSql()`, which replaced `is_scheduled` in stage 6; Overdue when marked), a
failed/expired/cancelled attempt or `failed_billing` (Overdue when marked), an attempt-less initial
event of a Pending Payment set, an attempt-less payment-recording type, else NULL), re-derived by
`syncBillingEventStatuses()` from every writer. Stage 1 adds no reader; since stage 2 the run's selection reads it (above), and since stage 3 the
displays do (`shownBillingEventStatus()`: the staff Billing Events list, its filter and detail, the
Members App ledger and Past Payments, a purchase's events), and since stage 4 the reporting readers
(the failed-payments badge, the Payments dashboard, Home's outstanding payments and pending-payment
members, the Payments timeline, the monthly billing chart, the Mandatory Products register), and since
stage 5 the action readers (`paymentActionsFor()` on the list and the Details view, the staff
settlement guard, Pay now, Cancel, the Billing Event audit entries, the member Payment Status). An
`overdue` obligation is actionable like a `failed` one, a `scheduled` one once it is due; the member
Payment Status counts `paid`, `pending`, `failed` and an attempted `overdue` event. Whether an event's
money was collected (receipts, refunds, an invoice's paid representation) stays `isPaymentCollected()`,
a question about the attempts that ignores cancellation (#2533). Where the column and the old
derivation differ it follows #3816: a staff waiver is `waived`
(the display says paid), a Pay now link raised on a scheduled obligation is `pending` (the display
says scheduled), and Save & Pay's attempt-less initial event is `pending` (the derivation says
paid). `npm run billing-events:sync-status` reports, and with `--execute` repairs, a drift.

**Manual run (#3566).** A superadmin may start the run from Cordel → Jobs at any time: the in-process
trigger sends `X-Job-Trigger: manual`, and `claimRun(…, { allowAfterCompleted: true })` then skips
the once-per-UTC-day rule while still refusing an overlap (`429`). Both runs are rows of
`billing_run_log`. The per-event safeguards are unchanged, so a manual run after the scheduled one
retries nothing attempted today and charges nothing the guard refuses. The admin relay does not
forward that header, so the scheduler's runs keep #780's rule.

Counters returned: `{ processed, succeeded, failed, waived, paused, overdue, receipts_issued,
invoices_issued, invoices_failed, paid_documents, scheduled_events }`. The first four are also written to
`billing_run_log`; the rest are reported only — a pause is explicable from its audit row, and a
receipt or invoice that failed to auto-issue is not a failed run.

**Automatic simplified invoices (#2648 stage 6).** After the charges, the run issues the
simplified invoice of every Billing Event generated from a schedule (`schedule_id IS NOT NULL`)
whose billing date has come — within the last `AUTO_INVOICE_CATCH_UP_DAYS` (7) days, at most
`AUTO_INVOICE_BATCH_SIZE` (500) per run — that is not cancelled, carries an amount and holds no
issued invoice yet, **whether or not it was paid** (`issueDueSimplifiedInvoices()` in
`api/src/api/billing-invoices.ts`, over `shouldAutoIssueSimplified()` in
`domain/billingInvoice.ts`). An unpaid one gets its not-paid representation; when it is paid
later, the existing invoice gains its paid representation and its `payment_status` moves to
`paid`, keeping its number and issue date. Every other event (a checkout's initial payment, a
purchase, a manual append) is issued its simplified invoice **when it is paid**, from the same
hook (`generatePaidRepresentations()`: the webhook / read-back settle, staff Pay Cash / Pay
Card, and both cash `record-payment` routes). An event that already holds an invoice of either
type gets none, so a transaction is never invoiced twice. Nothing is issued without the private
bucket. The VERI*FACTU Alta record is written with each invoice exactly as for a staff-issued one;
an event whose issue is refused (e.g. an invalid issuer NIF) is logged, counted in
`invoices_failed` and retried by the next run while it is inside the window.

**Every paid event gets its documents, and a failure is retried (#3511).** Every payment
completion path — the webhook / read-back settle, staff Pay Cash / Pay Card, Pay now, both cash
`record-payment` routes and the Admin's Save & Pay (desk or stored card) — calls
`ensurePaidEventDocuments()` (`api/src/api/paid-event-documents.ts`), which allocates the
event's **receipt number** (`issueReceiptNumber()`, under `receiptOwed()` in
`domain/paidEventDocuments.ts`: receiptable, paid, positive, not cancelled) and runs
`generatePaidRepresentations()`. Before #3511 a receipt number was allocated automatically only
for a nightly charge, so a checkout, a purchase or a desk payment showed *No receipt or
invoice* until staff asked for one, and the paths that did issue an invoice swallowed its failure
with no log. A failure now is logged with the event id and never touches the payment. The
nightly run then reconciles (`reconcilePaidEventDocuments()`, after the automatic invoices): every
event paid in the last `PAID_DOCUMENTS_CATCH_UP_DAYS` (7) days, at most
`PAID_DOCUMENTS_BATCH_SIZE` (500), that lacks its receipt number or (with the private bucket)
an issued invoice with its paid representation, gets them; it is reported as `paid_documents`
and never fails the run. Historical events are backfilled by hand:
`npm run billing:backfill-paid-documents` (dry run unless `--execute`, optional `--since
YYYY-MM-DD`; from the VPS as `node dist/scripts/backfill-paid-event-documents.js`), which issues
today's documents in the current series. Decisions taken: a cancelled event and a €0.00 one get
nothing automatically (a receipt stays available on demand for money collected on a cancelled
event); the receipt is the number, its PDF still rendered and stored on first read.

**A complete invoice replaces the simplified one (#2648 stage 7).** A complete invoice
requested for an event that already holds a standing simplified invoice (issued, not
rectifying, not rectified, not already replaced, its VERI*FACTU record not cancelled —
`replacementTarget()`) is issued with `invoices.replaces_invoice_id` naming it (migration 423,
UNIQUE), and its Alta record is **F3** with `FacturasSustituidas`. The simplified invoice is
never edited; the GET derives `replaced_by_invoice_id`, the replaced invoice gets no further
representation, and it cannot be rectified or have its record cancelled — the complete invoice
is the one that stands and is corrected. Decisions taken: the oldest standing simplified invoice
is replaced; the link is stored with VeriFactu off too; a simplified invoice already rectified or
cancelled no longer stands, so a complete invoice for that event is an ordinary F1.
A complete invoice is never issued for a **Cancelled** Billing Event (#4918): the issue route
answers `409` from the status read under the event's row lock, and the `⋮` action is disabled.

A settled charge also allocates a receipt number, **after** the charge transaction has
committed and in one of its own, with any failure logged and swallowed (see
[Receipts](#receipts)).

### B6. Dunning — six retries on a fixed schedule, then a pause (#4906, #785)

`api/src/domain/billingRetryPolicy.ts` holds the schedule and `decideDueEvent()` applies it, for
the scheduled run, a manual one and a Sandbox alike.

| Attempt | When | Shown as |
|---|---|---|
| Initial | the first run on or after the billing date | `0/6` |
| Retry 1 | at once, in the same run | `1/6` |
| Retries 2, 3, 4 | 1 day after the attempt before | `2/6`, `3/6`, `4/6` |
| Retry 5 | 4 days after retry 4 | `5/6` |
| Retry 6 | 7 days after retry 5 | `6/6` |

- Days are UTC calendar days since the attempt before was made, so a run a few minutes earlier
  than yesterday's does not lose a day. A missed run makes a retry late, never twice.
- Retry 1 is made only after a definite rejection, and is decided again under the event's row lock.
  When the initial attempt was in flight and its rejection arrives by webhook, retry 1 is made by the next run.
- Only the run's own provider attempts count. A staff Retry, Pay now or payment link uses up no
  retry, and the run leaves the event alone for the rest of the day it was made on.
- When retry 6 is rejected, every assignment the ProductSet carries — its first plan and any
  further one alike, since the event is the whole set's money (#4471 stage 4) — is **paused**:
  `pauseAfterLastRetry()` runs inside the transaction that closes the attempt and writes
  `recordStatusChange(… 'active' → 'paused', source 'system')`, an **audit row**. The run never
  charges that event again.
- Migration 620 stamps `auto_retry_stopped_at` on the failed events the previous rule (two failed
  days) had given up on, and the run never retries them. Staff collect them.
- Only a **provider rejection** counts. An unknown outcome (the provider threw, timed out or
  answered in flight) leaves an attempt with no definite status, which the charge guard then
  refuses to charge again until it is reconciled; a missing card attempts nothing (the event is
  marked Failed with no payment row, #3597, and uses up no retry).
- The surfaces that still show the pair (`failed_attempts`, `last_failed_at` on an assignment)
  derive it from the ledger: `domain/derivedBilling.ts` counts the failed provider attempts of
  the latest unresolved failed event by distinct UTC date.
- Reactivation stays **explicit**: settling the event never flips `paused → active`; staff use
  `POST /user-memberships/:id/reactivate`.

> **Decisions (2026-12-31, #4906)** — change them here if they turn out wrong:
> - **The pause moves with the last retry.** It always meant "the run has given up on this charge",
>   so a member keeps access while retries remain, about two weeks instead of one day.
> - **Events already given up on are not charged again** by the deploy of the new schedule.
> - **A staff attempt does not use up an automatic retry.**

### B7. Failure handling by the staff (#640)

The only automatic retry inside a run is retry 1 (B6). The two actions live on a failed Billing
Event and are implemented in `api/src/domain/billingEventPayments.ts`:

| | `POST /payments/billing-events/:id/retry` | `POST /payments/billing-events/:id/manual-payment` |
|---|---|---|
| Gate | `requireModuleWrite('PAYMENTS')` | same |
| Provider | one `executeRecurring()` call, and a **second only after a definitive refusal** of the first | none |
| Writes | one `payment_requests` row per attempt (`source 'retry'`, incrementing `attempt`), written `pending` under the event's row lock and `chargeGuard()` **before** the call | one `completed` row (`source 'manual'`, `provider 'manual'`) |
| In flight, unknown or no answer | the attempt stays `pending` for the webhook or the read-back; nothing else is charged, nothing is paused and `new_status` is `pending` | n/a |
| On failure | both rejected ⇒ every `active` plan the event's set carries is paused via `recordStatusChange` (`eventCarriedAssignmentsSql()`, #4471 stage 6: the event is the whole set's money, as for the nightly run's pause) | n/a |
| On success | `settleCycleAfterPayment()` — advances `next_billing_date` (only while it is today or earlier) **and** clears the dunning pair, in one transaction | same |

A payment request raised on a Billing Event names the event's assignment (`eventAssignmentSql()`)
only when the set carries exactly one plan; on a set carrying several it names none
(`anchor_plan_snapshot_id` NULL, #4471 stage 6), and its settlement commits each plan of the
event's own set (`assignmentsPaidBy()` in `payment-settlement.ts`) before the set is activated.

Both are refused unless `deriveBillingEventStatus()` says `failed`
(`isPaymentActionable()`), and both **never append a second Billing Event** — a Billing
Event is the charge, a `payment_requests` row is an attempt to settle it. That is why a
`failed_billing` later settled this way reads as `paid` and becomes receipt-able without a
special case.

Nothing notifies the member of a failed internal charge (decided on #779: staff-only,
in-app only — no email, no Slack).

#### Failed payments awaiting action (#779)

The staff's to-do list is the Billing Events list filtered by `failed`. A Billing Event is
**awaiting action** while `deriveBillingEventStatus()` says `failed` (`isAwaitingAction()`
in `domain/billingEventStatus.ts`), and one of the two actions above clears it by appending
a `completed` transaction. There is no status column. A failed event of 0 owes nothing and is
not counted (#4761, `domain/unresolvedPayment.ts`), though that list, the ledger, still shows it.

| Surface | What it shows |
|---|---|
| `GET /payments/billing-events/attention` | `{ count, oldest_created_at }` (`loadFailedPaymentsAttention()` in `api/src/api/payments.ts`) |
| Sidebar | A red count badge next to **Payments** and **Billing Events**, hidden at zero, polled every 60 s while that entry is visible |
| Payments dashboard | Since #4453 a *Total Failed / Overdue Billing Events* card (`failed_overdue` on the summary: the amount and count of obligations whose persisted status is `failed` or `overdue`, all-time) and a member debt ranking (`GET /payments/dashboard/member-debt`); the *Failed Payments Awaiting Action* card is gone |
| Both link to | `payments/billing-events?status=failed&order=asc`: the list is the queue, oldest first |

> **Decisions (2026-09-27, #779)** — change them here if they turn out wrong:
> - **Count events, not memberships.** The badge then matches the row count of the list it
>   opens. One event is one entry however many times it is retried (#4906).
> - **Recurring charges only.** A rejected or expired *first* payment writes no Billing
>   Event (A5 inserts `payment_recorded` only on `completed`), so it is not counted, and
>   the member usually retries it themselves. Surfacing failed checkouts would be its own
>   ticket.
> - **No extra role gate.** PAYMENTS read access sees the count, and the actions stay behind
>   `requireModuleWrite('PAYMENTS')`.
> - **Poll every 60 s.** The number changes about once a night.

#### Cancel and Refund (#2480)

| | `POST …/:id/cancel` | `POST …/:id/refund` |
|---|---|---|
| Gate | `requireModuleWrite('PAYMENTS')` | `requireRole('admin')` + flag `payments.billing_events.refund` + PAYMENTS write |
| Offered when | every status not already closed — `pending`, `scheduled`, `failed`, `overdue`, `paid`, `waived` (`can_cancel`, #4188) | money collected (`isPaymentCollected()`, cancelled or not, #2533) with refundable balance (`can_refund`) |
| Writes | `billing_events.cancelled_at`/`cancelled_by`; open attempts nothing was submitted for → `expired`, an in-flight one stays `pending` (#4188) | a new `payment_requests` row, `transaction_type 'refund'`, `refund_of_payment_request_id` → the collected attempt, `billing_event_id` NULL; `payment_refund_lines` for a line refund |
| Method | — | the original payment's own (`refundMethodFor()`, #2797): never chosen, a request naming another is a 400 |
| Provider | none | Cash / Card terminal: none. Monei: `refundPayment()` → `POST /v1/payments/{id}/refund` with the amount in cents, **after** the refund row is committed |
| Refused | already cancelled or expired 24h, or no payment status (409) | nothing collected / nothing left (409), a provider payment with no `provider_ref` (409), invalid amount or lines, a method other than the original payment's (400) |

A refund's money rules: collected = the latest completed `payment` attempt with method
`provider`/`cash`/`card_terminal`; refunded = completed **and pending** refunds (a pending
Monei refund reserves its amount until reconciled); a failed refund releases it. A Monei
answer of `REFUNDED`/`PARTIALLY_REFUNDED` completes the row (with `provider_status` and
`provider_refund_ref`); an HTTP 4xx fails it; a transport error leaves it pending. The
event's displayed payment status reads `refunded` / `partially_refunded` from completed
refunds. Nothing else moves: the original attempt, the ledger row, its lines, a receipt
or invoice, the attempt counter and every contracted item stay as they were (since #3298 stage 3 a
refund issues a *new* rectifying invoice, below; since stage 4 a partial one too).

**A refunded event shows it in its status** (#2480 follow-up, 2026-11-24). The Billing Events list and
detail report a paid event as `partially_refunded` or `refunded` from its completed refunds
(`displayBillingEventStatus()`); the status filter takes both values. It is display only:
`deriveBillingEventStatus()` still answers `paid`, so receipts, invoices, dashboards, the member's
Payment Status and the refund rules see the money as collected, a cancelled event stays `cancelled`,
and a pending or failed refund changes nothing.

**A pending Monei refund is settled later from Monei's own record** (#2480 follow-up).
`reconcilePendingProviderRefunds()` (`api/src/api/billing-event-refunds.ts`) — run by
`POST /billing/cleanup` until #4523 removed it from that job; the 30-minute payment-transaction
reconciliation (#4525) now applies the same rule per payment through `applyProviderRefundAnswer()` — handles each payment with a provider refund pending for
more than 10 minutes, it asks Monei how much of that payment it has refunded in total
(`getRefundedAmount()`, the payment's `refundedAmount`) and `allocateProviderRefunds()`
(`domain/billingEventRefund.ts`) decides, oldest first, which pending refunds that covers beyond
the completed ones: a covered refund is completed (with its Refund Receipt, #2935), one still
uncovered after `PENDING_REFUND_FAIL_AFTER_HOURS` (24) is failed and its amount released, and
the rest stay pending. A payment Monei cannot be asked about, or whose answer gives no total,
is left for the next run.

> **Decisions (#2480)** — change them here if they turn out wrong:
> - **A refund carries no `billing_event_id`.** It reaches the event through the attempt it
>   refunds, so the ~60 readers of "the event's latest attempt" need no change.
> - **Cancel expires open attempts** rather than leaving them pending, so a stale link cannot
>   pay a cancelled event. ~~A payment that still completes reads `paid` (money wins).~~
>   Reversed by #2533 stage 2, below.
> - **Cancelling a first payment leaves the membership `pending_payment`** — cancelling the
>   charge is not cancelling the plan.
> - ~~**Card terminal is a manual refund method** beside Cash; Monei is offered only for a
>   provider payment with a `provider_ref`.~~ Reversed by #2797, below.
> - **A pending Monei refund is not reconciled automatically** yet; it stays reserved.
>
> **Decisions (#4099)** — every non-final Billing Event can be cancelled:
> - **Non-final is `pending`, `scheduled`, `failed` and `overdue`** (`CANCELLABLE_BILLING_EVENT_STATUSES`,
>   `domain/billingEventStatus.ts`), read from the persisted `billing_events.status`. Paid (refunded or
>   not), waived, cancelled and `expired_24h` are final, and an event with no payment status (an
>   adjustment) offers no Cancel.
> - **A cancelled obligation leaves the run, Retry and Pay now** through the existing `cancelled`
>   status; its earlier attempts keep their own status and nothing is waived or marked paid.
> - **A cancelled future obligation is kept when its version is replaced**
>   (`replaceFutureScheduledEvents()` skips `cancelled_at`), so the successor version does not
>   generate that period again — the cancellation outlives a configuration edit.
> - **A plan whose failed charge is cancelled stays as it is** (a dunning pause is not undone):
>   cancelling the charge is not reactivating or cancelling the plan.

> **Decisions (#4188)** — Cancel in every state, never interfering with the provider:
> - **Cancellable is every persisted status but `cancelled` and `expired_24h`** (which already stamps
>   `cancelled_at`): `pending`, `scheduled`, `failed`, `overdue`, `paid` and `waived`. An event with no
>   payment status (an adjustment) still offers no Cancel.
> - **A payment being processed no longer blocks the cancellation.** An attempt submitted to the
>   provider with no known outcome (`canCancelPending()` false for it) is left `pending` — only its
>   page token is cleared — so the provider finishes it and the webhook settles it as usual: the
>   outcome (completed, failed) is recorded on the attempt and the event stays `cancelled`
>   (#2533 stage 2). Open attempts nothing was submitted for are still expired, so their link stops
>   working. The provider is never called by a cancellation.
> - **Cancelling a paid or waived event is administrative only**: no refund, no reversal; the completed
>   attempt, receipt and invoice stay, and a refund remains its own action (`can_refund` still answers
>   from `isPaymentCollected()`).
> - **An event in a cart awaiting payment keeps #3612's path**: it is cancelled with its cart, whose
>   own guards (`cancelPendingPurchase()`, refusing a payment still unresolved) are unchanged, because
>   that cancels the purchase too, not only the event.

> **Decisions (#4570)** — what a cancelled plan or recurring Product leaves in the future:
> - **"The plan or Product was cancelled" is read as "the new version no longer owes that period"**:
>   a cancellation commits a new Product Set version, and `cancelAttemptedObsoleteEvents()`
>   (`api/src/api/product-set-configuration.ts`, run by `activateWithEvents()` after the new window
>   is materialised) asks the new version's own plan, run to the latest candidate date
>   (`planScheduledEvents()` with `horizonUntil`, not the two-date window), whether any obligation
>   falls on the event's `(schedule, period)` or one of its lines'. Nothing names the cancelled item,
>   because a Billing Event line does not record which plan of a set it bills (as #4483 stage 2 found).
> - **Candidates**: across the Product Set history (an attempted event stays on the version that
>   created it), `billing_date > today`, persisted status `scheduled` or `failed`, not cancelled,
>   with at least one `payment_requests` row. `overdue`, `pending` (an attempt in flight) and every
>   final status are untouched; events with no transaction stay `replaceFutureScheduledEvents()`'s
>   (deleted). An event with no schedule on its row or lines (a one-off) is left as it is.
> - **Marked, never deleted**: `cancelled_at` / `cancelled_by` (the activation's actor, `System` when
>   none), audited as `cancelled` through `withBillingEventAudit()`. Its transactions keep their own
>   status and nothing is refunded or waived.
> - **A consolidated event still billing something is kept whole**: an event that also carries a
>   period of a plan or Product that runs on is still owed and stays open, the conservative choice,
>   because cancelling it would hold that period for ever (#4099) and the running item would never
>   be billed for it.
#### Refund Receipts (#2935, migration 426)

Every refund transaction that **completes** is documented by a Refund Receipt
(`refund_receipts`, one row per refund `payment_requests` row, `UNIQUE (payment_request_id)`):
a manual refund (cash, card terminal) gets it inside the transaction that records the refund;
a Monei refund gets it right after the provider answers `REFUNDED`/`PARTIALLY_REFUNDED`, in a
transaction of its own whose failure is logged and never undoes the refund (#787's reasoning).
A pending or failed refund gets none, and each partial refund gets its own. The number is its
own gapless per-gym, per-year series, `RR-YYYY-NNNN` (`refund_receipt_sequences`, never
`receipt_sequences`), allocated only by `issueRefundReceipt()` (`api/src/api/refund-receipts.ts`)
under the refund row's lock. The original receipt and every invoice keep their number and
contents; their stored PDFs are renamed (*Document numbers and file names* below).

**Every completed refund issues a rectifying invoice of the invoice it refunds, by differences**
(#3298 stages 3–4, migration 476). Once a refund is `completed`, `issueRefundRectification()`
(`api/src/api/billing-invoices.ts`) rectifies the event's standing invoice through
`rectifyInvoiceInTx()`, the manual rectify route's own writer: its own `SR-` or `FR-` number, R5 for a
simplified invoice and R1 for a complete one (TipoRectificativa `I`), its VERI*FACTU Alta in the
same transaction, and `invoices.refund_payment_request_id` naming the refund. The rectifying
invoice states **that refund's own figures**, negated (`loadDocumentFigures()` in
`api/src/api/invoice-figures.ts`, the one source of the PDF, the Alta's totals and its Desglose,
over the pure `refundRectificationLines()`): a Selected Line Items refund the lines it named at
the amounts it returned on them; a full or ad-hoc refund its amount spread over the event's lines
in proportion (largest remainder, to the cent; a full refund of the whole event states its lines
unchanged), each line keeping its own rate and a stored net scaled with it. So a partial refund
gets its own rectification, and a later one another against the same invoice, until their
amounts reach the invoice's total (`rectifiableRemainderCents()`). Staff's manual rectification
still cancels an invoice in full and is refused (`409 Invoice already rectified`) once anything
rectified it; a manual one leaves nothing for a later refund to rectify. The Refund Receipt (the
proof the money went back) stays its own record; the Admin links the two (*For refund …* /
*Rectified in …*) and lists every *Rectified by* on the original. Which invoice is
`refundRectificationTarget()`'s: issued, not rectifying, not cancelled in full, not rectified up
to its total, not replaced (a complete invoice that replaced the simplified one is the one
rectified) and not cancelled by an Anulación. It runs after the refund commits on all three
completion paths (manual, Monei's answer, the cleanup's reconciliation), best-effort: a failure
is logged and staff can still rectify by hand. Decisions: the reason printed is
`Refund <refund receipt number>`; a simplified invoice partly rectified is not replaced by a
later complete invoice (`replacementTarget()` already skips a rectified one, so that complete
invoice is an F1), unchanged from before.

The PDF ("JUSTIFICANTE DE DEVOLUCIÓN / REFUND RECEIPT", `lib/refund-receipt-pdf.ts`) prints the
gym's legal name, NIF and fiscal address; the payer's name and tax id (the event's issued full
invoice's customer data, else the member's NIF/NIE); the refund's date and time, amount,
currency, method, reference (`provider_refund_ref`, else the transaction id) and refunded
lines; and the original receipt number, payment date, amount and Billing Event. It is rendered
once into the private bucket (`refund_receipts.pdf_key`, `buildBillingDocumentKey()`) and served
by `GET /payments/refund-receipts/:id`, which never issues one. The Billing Events list reports
`refund_receipts` per event (the ⋮ menu's *View Refund Receipt* entries) and each refund
transaction its `refund_receipt_number`.

> **Decisions (#2935)** — change them here if they turn out wrong:
> - **No backfill**: refunds completed before migration 426 have no Refund Receipt.
> - **The refund reason is the refunded lines**: a refund records no free-text reason, so a
>   Selected Line Items refund prints its lines and any other prints none.
> - **No logo**: the receipt and invoice PDFs draw none today; the Refund Receipt follows them.
> - **The customer is the payer** (`payer_member_id`, else the member), the one the money
>   went back to.

#### Document numbers and file names (#4830, migration 603)

| Document | Number | File |
|---|---|---|
| Simplified invoice | `S-2026-0003` | `invoices/<number>-simplified-{not-paid,paid,partial-refund,refunded}.pdf` |
| Rectifying simplified invoice | `SR-2026-0001` | `invoices/<number>-rectifying-simplified-invoice.pdf` |
| Full invoice | `F-2026-0001` | `invoices/<number>-full-{not-paid,paid,partial-refund,refunded}.pdf` |
| Rectifying full invoice | `FR-2026-0001` | `invoices/<number>-rectifying-full-invoice.pdf` |
| Receipt | `R-2026-0003` | `receipts/<number>-receipt[-partial-refund,-refunded].pdf` |
| Refund Receipt | `RR-2026-0001` | `receipts/<number>-refund-receipt.pdf` |

When a refund completes, `renameRefundedDocumentsSafely()` renames the event's paid invoices and
receipt to the refund state of the payment. It is best-effort: a failure is logged, the PDF stays
readable under its old name, and the next refund or the migration script renames it.

`npm run billing-documents:migrate-keys` (dry run; `-- --execute` to write, `--gym=<id>` for one
gym) renames the PDFs stored under the names used before (`<row id>….pdf`) and empties
`refund_receipts/`. For each PDF it copies, compares, re-points the record, reads the document
back through it and only then deletes the old object, so it can stop anywhere and be run again.
What the records cannot decide is printed as `AMBIGUOUS` and left alone.

> **Decisions (#4830)** — change them here if they turn out wrong:
> - **The series fit the Spanish invoicing regulation** (Real Decreto 1619/2012, arts. 6 and 7):
>   numbers are consecutive within each series, separate series are allowed when there is a reason
>   for them, and rectifying invoices must have their own. To be confirmed by the gym's tax adviser.
> - **Existing series carry on**: the first `R-` receipt follows the last `YYYY-NNNN` one, and
>   `RR-` follows the last `R-` Refund Receipt. `SR-` and `FR-` start at 1, because they split what
>   was one `R-` series.
> - **An unpaid invoice's PDF is `…-not-paid.pdf`** and a refunded full invoice's
>   `…-full-partial-refund.pdf` / `…-full-refunded.pdf`: the issue names neither.
> - **A PDF stays in the gym folder it is in**: a gym renamed since keeps its old folder name.

#### A refund goes back through the original payment method (#2797)

`refundMethodFor()` (`domain/billingEventRefund.ts`) answers the one method a collected
payment is refunded through: `provider` for a payment taken through the provider (MONEI's
refund on that same payment, `provider_ref`), `cash` for a cash payment, `card_terminal`
for one taken on an external terminal. The two manual ones call no provider: the row
records that the gym returned the money itself. `GET …/refund-options` reports it as
`method: { code, name, manual }` (the name is the attempt's own `payment_method_name`
snapshot, #2451) and the Refund modal shows it read-only; the request body names no method.

> **Decisions (#2797)** — change them here if they turn out wrong:
> - **A request that names another method is a 400**, not silently overridden, so an old
>   client cannot believe it refunded in cash what went back to a card.
> - **A provider payment with no `provider_ref` cannot be refunded** (`409`, on the options
>   read and on the refund). There is no transaction to refund, and handing it back through
>   another method is what the ticket forbids. Before #2797 it was offered Cash / Card terminal.
> - **One original payment per event.** The collected attempt is still the latest completed
>   one (the charge guard allows a single settled attempt per event), so every refund of an
>   event names the same `refund_of_payment_request_id` and there is no mix of methods to resolve.

#### Provider status comes only from the provider (#3289)

`payment_requests.status` is the application's own lifecycle (`pending`, `completed`,
`failed`, `expired`) and is **not** a provider status. `payment_requests.provider_status`
(nullable, no default) holds only a status the provider itself returned — a provider API
response that names one (`executeRecurring()`), a signature-checked webhook, or an
identity-checked read-back (`getPaymentStatus()`) — stored through
`normaliseProviderStatus()` (trimmed, uppercased). Nothing else writes it: creating a request
or a hosted checkout, picking a payment method, cash / card terminal / waive, a Product Set
moving to `pending_payment`, a member returning from or cancelling the hosted page, or a
provider answer that carries no status. An answer with no status still decides its outcome
from the provider's `success` flag, exactly as before; it simply stores nothing. A later
answer with no status never erases one already received (`COALESCE(?, provider_status)`).

The normalized payment status is `normalizePaymentStatus(provider_status)` and nothing else:
`NULL` provider status → `NULL` normalized status (rendered `—`), with no fallback to the
request's or the Billing Event's internal status. Since #3352 there is no overlay at all: a
refund is the Billing Event's own `status` (`displayBillingEventStatus()`, `refunded` /
`partially_refunded`, on the staff list and Details and on a purchase's event), and the
normalized payment status of a refunded payment stays what the provider reported for the
payment (`completed` for `SUCCEEDED`). A Member's aggregated Payment
Status (#2574, `memberPaymentStatusSql()`) is a different, documented read and keeps its
fallback to the attempt's internal status.

#### A cancelled Billing Event stays cancelled (#2533 stage 2)

A Billing Event carries three independent answers: its **status** (administrative,
derived by `deriveBillingEventStatus()`), the latest attempt's **payment status**
(`payment_requests.provider_status`, the provider's own value verbatim) and its
**normalized payment status** (`normalizePaymentStatus()`). The normal lifecycle is
unchanged — `pending` → `paid` on a completed attempt, → `failed` on a rejected one — but
`cancelled_at` outranks it: a cancelled event reads `cancelled` whatever arrives after it.

| After Cancel the provider answers… | `status` | `payment_status` | `normalized_payment_status` | Side effects |
|---|---|---|---|---|
| `SUCCEEDED` | `cancelled` | `SUCCEEDED` | `completed` | the attempt is completed; **no** ProductSet activation, assignment commit or purchase completion (`settleInTransaction()` logs a warning for refund review) |
| `FAILED` | `cancelled` | `FAILED` | `failed` | the attempt is failed; not in the failed-payments queue |

Readers that ask about money ask the payment result, not the status:
`isPaymentCollected()` decides receipt eligibility (`isReceiptableEvent()`) and `can_refund`,
so money collected on a cancelled event is receiptable and refundable. Readers that ask
about obligations ignore a cancelled event: `paymentActionsFor()` offers nothing,
`guardActionable()` refuses Retry / Manual payment / Waive with 409, the failed queue, Home,
the Payments dashboard and the member's Payment Status keep their `cancelled_at IS NULL`
filter. No new attempt is raised on a cancelled initial event: a staff payment link, the
member's Pay now and `POST /user-memberships/:id/record-payment` answer
`409 billing_event_cancelled` (`openInitialEventForAssignment()` reports `cancelled`).

> **#3332**: the `recorded` fallback is gone. A Billing Event with no attempt whose type records
> no payment (`adjustment`, the retired `status_changed`, a `card_verification`) has **no** status
> (`deriveBillingEventStatus()` answers `null`, the Admin shows `—`, the member no pill), and a
> `waived_billing` with no attempt reads **`waived`** — never `paid`, so `isPaymentCollected()`,
> receipts and refunds still see no money. `GET /payments/billing-events` never lists a
> `status_changed` row or an attempt-less `card_verification`; `?status=recorded` is a 400.

> **Decisions (#2533 stage 2)** — change them here if they turn out wrong:
> - **The vocabulary is unchanged** (`paid | failed | pending | scheduled | recorded | cancelled`);
>   the ticket's `pending_payment`/`canceled` are the existing `pending`/`cancelled`, and
>   `normalized_payment_status` stays derived on read from the stored raw status (stage 1),
>   not a new column.
> - **A completed payment on a cancelled event activates nothing** (ProductSet, assignment,
>   one-time purchase). The card the payment stored is still stored: it is the payer's fact,
>   not a status.
> - **A failed attempt on a cancelled event is not in the failed queue**: the queue is the
>   staff's work list of obligations, and a cancelled event is none.
> - **The paid-only dashboard counts keep excluding cancelled events**; the money stays visible
>   on the event (normalized `completed`) and in its refund state.

### B8. `POST /billing/cleanup`

`payment_requests` carries **two** deadlines and they are not interchangeable (#789,
`api/src/domain/paymentRequestExpiry.ts`). `page_token_expires` (creation + 10 minutes)
bounds how long the checkout *link* may be **opened**; how long the member may then take to
pay through it is a different, much longer question — Card Input, a 3DS redirect, and Monei
retrying its webhook after a transient 5xx of ours.

What tells the two apart is `page_token` itself: §A4's page load is the only writer that
clears it on a row still `pending`, so a `NULL` token *is* the record that someone opened the
page. Cleanup therefore runs two statements:

```sql
-- Never opened: expires with its token, because no payment can be in flight.
UPDATE payment_requests SET status = 'expired', page_token = NULL
WHERE status = 'pending' AND page_token IS NOT NULL
  AND page_token_expires < UTC_TIMESTAMP()

-- Opened: written off only once the provider has plainly never resolved it.
UPDATE payment_requests SET status = 'expired'
WHERE status = 'pending' AND page_token IS NULL
  AND page_token_expires < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? HOUR)
```

The grace period is `abandonedRequestHours()` — `PAYMENT_REQUEST_ABANDONED_HOURS`, default
24, **floored at 1** so a deployment that sets `0` cannot reintroduce a deadline shorter than
a checkout takes. It is added in SQL, keeping the comparison in the same UTC clock
`page_token_expires` was written against.

**Before writing an opened request off, cleanup asks MONEI** (#2087,
`reconcileAbandonedRequests()` in `api/src/api/payment-settlement.ts`). The opened rows past the
window that carry a `provider_ref` are read back, at most `RECONCILE_BATCH_SIZE` (200) per run:

- MONEI says it succeeded → settled as completed (`via: 'cleanup'`), plan activated, never
  expired — this is the member who paid while the webhook was lost, whom the old statement
  expired and `expirePendingPayments()` then returned to Draft, deleting the request and the
  Billing Event;
- MONEI says it failed / expired / was cancelled → settled with that outcome;
- MONEI still reports no outcome (or names another order) → expired by the statement above,
  as before;
- MONEI cannot be reached, or the row is past the batch → left `pending` for the next run.

The second statement therefore only expires rows with no `provider_ref` or rows MONEI was asked
about and still reports pending. `reconciled` counts the rows MONEI's answer settled.

> **Decisions (2026-10-25, #2087)**: at most 200 lookups per run; a request MONEI still reports
> pending after the window is expired as before; an unreachable MONEI leaves the row for the
> next run (it runs twice a day, #781).

Answers `{ expired, expired_unopened, expired_abandoned, reconciled, purchases_cancelled }`. **`expired` stays the total**,
because `.github/workflows/billing-run.yml` parses that field by name (#778); the two
components are reported beside it, not instead of it. It runs twice a day because the
workflow does (#781), which is harmless: expiring stale pending requests is idempotent.

> Until #789 this was one statement on the ten-minute deadline, which expired requests
> members were part-way through paying — and §A5's `pr.status !== 'pending'` guard then
> skipped the completed webhook, so the money moved and Gymdesk kept no record of it: no
> `payment_methods` row, no `next_billing_date`, and the member app still offering to pay.
> Do not collapse the two deadlines back into one, and do not add a shorter window that
> expires an opened request.

Since #1121 stage 2 it runs a third statement, and it is about `member_products` rather than
about money: every purchase still `pending_payment` whose payment request is no longer
pending becomes `cancelled` (`cancelAbandonedPurchases()`,
`api/src/api/me-products.ts`). The pending key is UNIQUE, so a purchase left pending by an
expired request or a `failed` webhook that never arrived would block that member from ever
buying the Product again. It is keyed on the **request's own status**, including the rows the
two statements above just expired, so there is no second definition of when an attempt is
over, and it is reported beside the totals rather than folded into `expired`.

### B8b. Reconcile Payment Transactions (#4525)

`POST /payment-transactions/reconcile` (`api/src/api/payment-transaction-reconcile.ts`, job
`payment_transaction_reconcile`) runs every 15 minutes (`payment-transaction-reconcile.yml`,
`*/15 * * * *`, dev and pro, since #4569) and asks MONEI for the current state of every payment transaction
still `pending` on our side. Where `POST /billing/cleanup` only asks before it writes an
abandoned request off, this job asks within the quarter hour, so a webhook that never arrived costs a
member at most fifteen minutes rather than a day.

**Scope** — a `payment_requests` row is reconciled when all of these hold, and is otherwise
neither read back, written nor counted:

- `status = 'pending'`, `method = 'provider'` (cash, waive and card-terminal attempts have no
  provider record);
- it has a provider payment to ask about: its own `provider_ref` for a `payment`, its original
  payment's for a `refund`;
- it is at least `REFUND_RECONCILE_MIN_AGE_MINUTES` (10) old, so a checkout, a charge or a refund
  call still in flight is not raced.

At most `RECONCILE_BATCH_SIZE` (200) payments and `REFUND_RECONCILE_BATCH_SIZE` (100) refunded
payments per run, oldest first; the rest wait for the next run.

**What an answer does** — exactly what the same answer does anywhere else:

- a payment goes through `settleFromProviderLookup()` (`via: 'cleanup'`, the system read-back's
  audit source): a definitive status settles it (completed / failed / expired, with every side
  effect of §A5), an in-flight one writes nothing; an answer for another order is not applied;
- a refund goes through `applyProviderRefundAnswer()` (`billing-event-refunds.ts`), the cleanup's
  own step: MONEI's refunded total completes the pending refunds it covers (with their Refund
  Receipt), one still uncovered after 24 hours is failed, the rest stay pending.

**Metrics** — the unit is the payment transaction; `processed = updated + skipped + failed`
(`created` and `deleted` are always 0):

| Outcome | When |
|---|---|
| `updated` | MONEI's answer settled it (any final status) |
| `skipped` | MONEI reports no final outcome yet, or another writer settled it first — it stays as it is |
| `failed` | MONEI could not be asked (or no provider is configured), answered for another order, or the answer could not be applied — retried next run |

A failure is caught per transaction (a refunded payment's lookup counts once for each of its
pending refunds), so one transaction never stops the rest; a `failed` count makes the run a
Warning in Cordel → Jobs.

> **Decisions (#4525)** — change them here if they turn out wrong:
> - **The scope is "MONEI can be asked about it"**: pending, through the provider, with a
>   provider payment id. Both transaction types are in scope; nothing else is.
> - **The 10-minute minimum age is the refund step's existing rule**, applied to payments too.
> - **The batch caps are the cleanup's** (200 payments, 100 refunded payments).
> - **A request MONEI still reports pending is left pending**, never expired: writing an
>   abandoned request off stays the cleanup's (§B8), after its own window.
> - **`POST /billing/cleanup` is unchanged**: its read-back before a write-off stays, so the two
>   overlap harmlessly (a settled row leaves both scopes).

---

### B9. The rolling window of future obligations (#3445)

An Active Product Set keeps its next **two positive** billing dates persisted as Scheduled
Billing Events, **across all its schedules** (stage 2: the window is the set's, not each
schedule's). `materialiseScheduledEvents()` asks `planScheduledEvents(…, { positiveOnly: true })`:
every line is dated on its own schedule by the engine, a cycle that owes nothing (a free, Pre-paid
or fully discounted period) is dropped and holds no slot, and `selectGlobalWindow()`
(`api/src/domain/billingWindow.ts`) keeps the two earliest distinct dates with something positive
on them; the engine's horizon is doubled (`MAX_WINDOW_SCAN_CYCLES` = 64 cycles at most, inside the
engine's 36-month cap) until two such dates are found or the contract has none left. A monthly fee
and a four-weekly locker therefore hold two dates *between them*; a later date of either waits until
the window advances.

**Only a `scheduled` event holds a slot (#4920).** Each planned obligation is classified by the events
already holding it (`obligationState()`), and the plan is widened by exactly the slots still missing
(`nextWindowCycles()`) until two dates hold, or will hold, a `scheduled` event:

| The obligation's event | Written again? | Holds a slot? |
|---|---|---|
| none | yes | yes |
| `scheduled` | no | yes |
| `paid`, `waived` (settled; a pre-paid one is written as `paid`, #4696) | no | no |
| `failed`, `overdue`, `pending` (a debt, still collected on its own event) | no | no |
| `cancelled` (staff gave the period up, #4099) | no | no |
| an initial event whose checkout closed unpaid (`expired_24h`, or cancelled with no attempt paid or unresolved) | yes: it billed nothing, so its period is released | yes |

An obligation dated today counts while it is `scheduled`; once the day's billing run has attempted it,
the next maintenance schedules the date after.

A prorated first stretch is a stub, not a cycle, and is persisted beside the
two (#2125 stage 9); a one-off is persisted as before.

**Consolidation.** All the positive obligations that fall on one kept date — whatever schedule owns
them — are ONE Billing Event. The event row is filed under one schedule (`primaryScheduleIndex()`:
the plan schedule when it has a line on the date, else the oldest), so `UNIQUE (schedule_id,
period_start)` stays its backstop, and each line records the obligation it bills
(`billing_event_lines.schedule_id` / `period_start` / `period_end`, migration 490). An obligation
counts as persisted when an event is filed under its `(schedule, period)` **or** a line carries it,
which is what the idempotency check, `loadPaidThroughForSchedule()`, the schedule realignment and
the Payments History and Forecast read. An existing event is never rewritten: an obligation found
new on a date that already holds an event of the set (one written before stage 2, one schedule
each) is persisted as an event of its own rather than appended.

The window is filled on activation (`activateWithEvents()`, i.e. on payment confirmation or a free
commit) and replenished by `POST /billing/maintain-window` (`INTERNAL_JOBS_SECRET`,
`maintainBillingWindow()` in `api/src/api/billing-window-maintenance.ts`): every `active` set, one
transaction each under its row lock, the same writer, so an obligation already persisted for its
`(schedule, period)` — attempted, paid or not — is never rewritten, and `UNIQUE (schedule_id,
period_start)` is the backstop for a concurrent call. It charges nothing and writes no payment
request. It answers `{ run_date, product_sets_examined, product_sets_updated, events_created,
obligations_examined, lines_consolidated, zero_value_skipped, already_covered, failures, …, metrics }`,
and `500` when any set failed (the others are still done; a retry is safe). Each entry of `product_sets`
says how many `scheduled` events the set holds (`scheduled_events`), what was not counted
(`held_by_status`), the passes it took (`attempts`) and why it is below target (`reason`:
`fewer_future_obligations`, `window_not_persisted`, `recoverable_error`, `error`). A set stopped by a
lock, a lost connection or a concurrent writer, or left incomplete, is tried again once the others are
done (`MAX_WINDOW_PASSES` passes in all, none started after 150 s); `product_sets_retried` and
`product_sets_recovered` count them (#4920). It claims
no run-log slot (it is idempotent) and records a `job_run_log` row as `billing_window_maintenance`.
Its standard `metrics` (#4531) count **Billing Events**, never Product Sets: `created` an event
inserted (in a Sandbox, one that would be), `skipped` an existing event found already holding a
planned obligation — counted once by id however many consolidated obligations it holds, so it is
never `already_covered`, which counts obligations — and `failed` an identified event whose insert
failed; `updated` and `deleted` are 0, since the pass never rewrites or removes an event. A set
that fails rolls back, so nothing it inserted counts as created; a set with nothing to materialise
counts nothing. Every Product Set counter (`product_sets_*`, `failures`) stays beside them as a
supplementary diagnostic, and the scheduled run, Debug and Sandbox go through one per-set pass
(`passProductSet()`) and one tally, so the three count alike.
It is fired daily at 05:23 UTC (and on demand, `workflow_dispatch`) by
`.github/workflows/billing-window-maintenance.yml` through the admin relay (#3444), a workflow of
its own so a maintenance failure never stops `billing-run.yml`'s charges or the reverse; a
`concurrency` group keeps two runs from overlapping, and a red run is retried by re-running it.
Its scheduled workflow is #3444.

### B10. A family member's removal changes who pays for what they take (#4483 stage 2)

Removing a non-owner member from their family (`DELETE /members/:id/family/members/:otherId`) moves their individual plans and standalone recurring Products out of the other members' Active Product Sets into an Active set of their own (`moveRemovedMemberItems()`, `api/src/api/family-member-move.ts`), in the removal's one transaction:

- **The old payer**: a new Active version of each set that held a moving item, without it. `activateWithEvents()` deletes that set's obsolete future events (scheduled, after today, never attempted or cancelled, as on every version change) and materialises the window again from what is left.
- **The new payer** (the departing member): a new Active version of their own set, or v1 of a new one, that links the moved plan snapshots and line rows unchanged. Its window is materialised on the member's own schedules. A schedule is the owner's (`UNIQUE (owner_member_id, schedule_key)`), so each schedule a moving item billed on is mirrored: the member's schedule with the same anchor and cadence when they hold one, else a new one with that anchor and cadence. The moved rows' `schedule_id` (and `member_id`) are re-pointed in place, which keeps every billing date and proration exactly as it was.
- **Nothing already in the ledger moves**: past events, paid, attempted, waived, refunded and cancelled ones, and every `payment_requests` row, stay with the old payer's sets.
- **The day a charge is due**: `replaceFutureScheduledEvents()` keeps an event due today (and a later one already attempted, cancelled or paid up front, such as an initial payment for a period that has not started). That charge still bills the moving item to the old payer, and the new payer's schedule is a different row, so materialising it would bill the same period a second time. The removal is therefore refused (`409 removal_billing_due`, with the dates) while any such event of a moving item's schedule, dated today or later, exists; once the date has passed it goes through and the next period is the new payer's. *Decision taken (#4483 stage 2): refuse and retry, rather than re-attributing a charged period's lines to the new schedule, because a Billing Event line does not record which plan of a set it bills.*
- **Guards**: an involved payer with an unresolved past-due charge (`loadEditLock()`, `409 edit_locked`) or an open cart (`409 in_flight`) refuses the removal, and the payer-change check runs after the move, and for a removal it counts only what is already past and unsettled (#4560): a departing member with no stored card is refused (`409 payer_without_card`) only for a scheduled charge dated before today or a failed one never completed, while charges scheduled for the future move to them and never block — nothing is collected by the removal, and the nightly run marks such a charge Failed if no card is stored by its date (#3597).

### B11. A member joining a family hands their costs to its owner (#4485)

The inverse of B10. Adding a member to a family (`POST /members/:id/family/members`) with running individual plans or standalone recurring Products of their own moves them to the destination family's owner (`moveJoiningMemberItems()`, the same writer as B10 with the owner as recipient), in the join's one transaction and only with `confirm_transfer: true`:

- **The joining member**: a new Active version of their own set without the moving items (empty, since anything else refuses the join). Its regeneration deletes their obsolete future events; nothing is left to bill.
- **The owner**: a new Active version of their set (v1 when they hold none) linking the moved plan snapshots and line rows unchanged, re-pointed at the owner (`member_id`; `owner_is_beneficiary` is false, the joining member stays the only beneficiary and the line's assignee) and at the owner's schedules with the same anchor and cadence. Its window is materialised again, so every billing date is kept.
- **Nothing already in the ledger moves**, and the same day-of-charge refusal applies (`409 join_billing_due`), as do `edit_locked` and `in_flight`. **The destination owner's stored card is never asked for** (#4642): before anything moves, `checkJoiningMemberPayments()` refuses the join only for the joining member's own payments — one in flight (`409 payment_in_flight`) or a past, unsettled charge of their active set (`409 unsettled_payments`, the B10 removal's #4560 notion). An owner with no card takes over the future charges; the nightly run marks them Failed if no card is stored by then, as for any card-less payer. No card moves.
- *Decisions taken (#4485):* a Family (`shared`) Product line in the joining member's own set blocks the join even when it is linked to a Professional Service, because the solo family it would stay with is dissolved by the join (the Professional Services wallet itself follows #2670 stage 2's re-pointing and is never moved by this); a plan in their set covering anybody else blocks as a shared plan.
- *Decisions taken (#4642):* "pending/unsettled payments" is the removal's #4560 notion (a payment in flight, a scheduled charge dated before today, a `failed_billing` with no completed attempt), counted whatever the joining member's or owner's cards; it gets its own code `unsettled_payments` rather than reusing `payer_without_card`, which names a card. The move's own `edit_locked` / `in_flight` / `join_billing_due` refusals stay (they protect the owner's set against double charges), and a non-owner of a family with others still cannot join directly (`already_in_family`) — staff remove them first, as before.

### B12. An owner change moves no charge written before it (#4645 stage 2)

Changing a family's owner (`PUT /members/:id/family/owner`) only flips `family_members.is_owner`; no Product Set, stored card, Billing Event or payment moves. What decides who pays an event is now the payer **recorded on it**:

- **Written once, at creation**: every writer of a chargeable or staff-recorded Billing Event stamps `billing_events.payer_member_id` with the owner in force at that moment (`payerForNewEvent()` in `api/payer-resolution.ts` — the materialiser's scheduled charges, `POST /billing-events`, `POST /payments` events, Promotion adjustments, cash recorded on an assignment, class-package purchases; settlement's fallback ledger rows take the request's own `recordedPayer()`). The cart and Members App writers already recorded it.
- **Read as final**: `resolveEventPayer()` (`domain/payerResolution.ts`) / `eventPayerSql()` answer the recorded payer when present, else the old dynamic resolution (the beneficiary's current Family Owner, else the beneficiary). The nightly run, the card-removal guard, staff Retry, Pay now (state, Automated, hosted link) and the payer's own Pay now all read it, so a charge written before the change is collected from the original payer's card even when it falls due after it.
- **Legacy rows are frozen at the change**: before `is_owner` moves, `freezeOpenEventPayers()` (`api/families.ts`) records the outgoing owner on every still-open event of the family's members whose payer is not recorded (`scheduled`, `pending`, `failed`, `overdue`, or an unstatused `charge_created` / `failed_billing`, never cancelled, with no completed attempt). A recorded payer and a settled row are never touched.
- **The change is never refused for a charge**: `PUT …/family/owner` no longer runs `checkFamilyPayerChange()` (no `payer_without_card`, no `payment_in_flight`), because no existing obligation changes payer. Charges written after the change go to the new owner; a card-less new owner's are marked Failed by the nightly run, as for any card-less payer (B11's #4642 rule).
- **Purchases** keep `purchases.owner_member_id` (the owner of the Product Set the cart was opened on); the change never rewrites one.
- *Decisions taken (#4645 stage 2):* the payer-change check is dropped for the owner change only — a member removal and a family dissolution keep it, since there the departing member deliberately takes over their own past-due charges (#4560); a legacy open event is frozen to the outgoing owner rather than left to the dynamic resolution (that is the only way "a pending charge stays with its original payer" holds for rows written before payers were recorded), and a settled legacy row is left NULL because `recordedPayer()` already reads it as its beneficiary; `card_verification` events stay unrecorded (no charge, the card is the member's own).

### B13. A family change moves no pending payment, and its dialog lists the ones that stay (#4645 stage 4)

The Admin's Remove member and Add member (transfer) dialogs show, before the confirm, the payments that stay with whoever owes them. `loadPendingPayments()` (`api/src/api/family-pending-payments.ts`) reads them for the previews (`pending_payments` on `GET …/family/members/:otherId/removal` and `…/members/joining/:otherId`): the Billing Events whose payer (`eventPayerSql()`) is the **family owner** on a removal and the **joining member** on a join, each with its stored name (else its first line's) and `amount`, and the total.

- **What counts as pending**: due and unsettled — persisted status `pending`, `failed` or `overdue`, or `scheduled` (or an unstatused legacy `charge_created` / `failed_billing`) dated today or earlier; never cancelled, expired, or with a completed payment request.
- **The writes match the dialog**: the join and the removal run `freezeOpenEventPayers()` (B12) on the family being left before the membership moves, so a legacy open event keeps the payer it resolves to now. A removal then records the **leaver** as payer of the future, unattempted `charge_created` events of their new Active set: B10's materialiser wrote them while the leaver still belonged to the family, so `payerForNewEvent()` had resolved the family owner, whose card the nightly run would otherwise have charged.
- *Decisions taken (#4645 stage 4):* a future scheduled charge is not listed — the change regenerates the future billing of what it moves, so it is not a debt either side carries through it; the Admin has no owner-change control since #2259, so §7's "transfer to the new Owner" dialog is the Add member transfer dialog (the joining member is the owner of their solo family, the destination owner the new one); the removal lists all of the owner's pending payments, not only the leaver's, since the payer — not the beneficiary — is who owes them (stage 1's rule).

## D. Product purchase (member, one-off)

A member buying a Product from the Members App (#1121 stage 2, §5/§6; Promotions on it
#1118) — self-service and final, no staff approval (the thread's `Q3`). It reuses §A's
infrastructure end to end and adds no second payment mechanism:

1. **`POST /me/products/:id/purchase`** (`api/src/api/me-products.ts`) reads the Product
   through `memberProductCatalogueSql()` — the very predicate that decided what the member
   was *shown* (stage 1), so a `staff_only`, inactive or deleted Product is a 404 here as
   surely as it is absent there. A member must not be able to buy what they cannot be shown.
2. It refuses, as a code the Members App translates: `recurring_not_supported` (stage 2 buys
   a **one-off**; `isRecurringFrequency()` decides, #550), `no_price`, and
   `purchase_pending` (409 — a checkout already in flight).
3. It charges the **quoted** figure: the VAT-inclusive `price_incl_tax` the catalogue
   showed, or — where the member applied a Promotion — that Promotion's own final price,
   through `toMinorUnits()` at the provider boundary. Nothing re-rates or divides it (a
   Sessions package is the price of the whole package, #942).
3b. **An applied Promotion (#1118 §5)** is named by the request as a `promotion_id` and
   nothing else: the route re-reads it through the very loader that produced the offer
   (`loadPromotionOffers()`, `api/src/api/member-product-promotions.ts`) and prices the
   charge from the answer, so a price named by the browser is ignored and a Promotion that
   expired, was switched off or was re-configured between the quote and the Buy answers
   `409 promotion_not_applicable` rather than charging a price the gym no longer offers.
   Which Promotions are offered at all is `api/src/domain/memberProductPromotion.ts`' one
   rule (the Promotion's own grant row for that Product — the thread's `Q4`, no second
   relation — `applies_to = 'product'`, inside its window, `only_applicable_for_new_members`
   through #927, and only where it prices the Product **lower than its own price and above
   nothing**).
4. One transaction writes the `payment_requests` row (`source = 'product_purchase'`,
   `user_membership_id` **NULL**, `consent_given_at` stamped — the member goes through the
   hosted page's consent), the `member_products` row (`pending_payment`, carrying the
   snapshot) and, where one was applied, the `member_product_promotions` row that freezes
   the Promotion (migration 229: its name, its `(action, value)` pair, its duration in
   billing cycles and both amounts). The member is handed the checkout URL. Tapping *Apply
   promotion* in the app persists nothing — §7 binds the snapshot to "the resulting
   purchase", so there is nothing for it to hang off before one exists.
5. **The hosted page** words it as a one-off: `GET /payment-page/token/:token` reports
   `purpose: 'product_purchase'` plus the snapshot's `itemName`, and the page's consent
   sentence says *Es un pago único* rather than the fee's "until you cancel your
   membership".
6. **§A5's webhook** settles it on its own branch: the request is completed, a
   `product_purchase` Billing Event is written with **no** ProductSet (money did
   arrive, so it belongs in the ledger the member's Payments card and the staff pages read),
   and the purchase becomes `active` with `purchased_at`. That branch deliberately stores
   **no card** (a one-off authorises one charge; #788 is where a card comes from), stamps
   **no** `next_billing_date` and clears **none** of #785's dunning counters — a rejected
   membership cycle is still owed after a member buys a locker. A `failed` or `expired`
   outcome cancels the purchase instead. The Billing Event carries `payment_requests.amount`,
   which is the **discounted** figure where a Promotion was applied — #1118 §14's "the
   resulting Billing Events must be generated using the Promotion snapshot", true by
   construction rather than by a second pricing path.
7. Idempotency (#1118 §10) is the webhook's existing "already processed, skipping" guard,
   `UNIQUE (payment_request_id)` and the purchase `UPDATE`'s own `status = 'pending_payment'`
   constraint — so a retried delivery completes one row and writes one Billing Event.
8. **Afterwards**, staff read the purchase and its frozen Promotion at
   `GET /members/:id/products` → the Member card's **Products & Services** section (#1118
   §11–§13). That read joins neither `products` nor `promotions`: every column on screen is
   the purchase's or the application's own snapshot, so a Promotion later edited from 50% to
   30% still reads 50% there.

**Not here yet**: a recurring Product. `Q3` asks for the system to "create or update the
billing event plan for such member", which is a second recurring schedule beside
`user_memberships.next_billing_date` and therefore a change to what the nightly run charges,
not a shop. Until that stage lands, a recurring Product is offered with **no Buy action at
all** (#1073: a control that cannot work is absent, never broken) — and a Periodic
Promotion grant's duration therefore has no purchase to apply to yet, which is why §6's
"duration in billing cycles" is reported on the offer and reads as nothing for the one-off
grants that *are* purchasable (the thread's `Q5`). A Promotion that prices a Product to
nothing is also not offered: this flow buys a Product by paying for it, and granting one for
free is a decision a ticket has to take.


### D2. Several standalone cart purchases, one payment (#2949 stage 4)

A one-time purchase can wait in the cart as an `in_cart` row no Product Set carries: written by
staff as a draft (#1657) or by the member through `POST /me/cart/purchases` (no Product Set
created). `startCartCheckout()` (`api/src/api/cart-checkout.ts`) pays all of them, or the
`purchase_ids` named, from `POST /me/cart/checkout` (the member; a family beneficiary gets
`403 family_owner_pays`) or `POST /members/:id/product-purchases/checkout` (staff):

1. The cart is read after the cart expiry (#2962, since #3274 the purchase's one clock, `expireCarts()`); empty → `409 cart_empty`, a named id not
   in it → `404 purchase_not_in_cart`, a zero total → `409 nothing_to_pay` on the member's route.
   **Since #3845 the staff route completes a zero total instead** (`completeWhenFree`): no method,
   no provider call and no `payment_requests` row; one €0.00 `product_purchase` Billing Event with
   its lines (read `paid` with no transaction, #3082's waived purchase), each purchase moved through
   `pending_payment` to `active` by `completeUnpaidPurchases()` (the confirmed payment's own
   completion), answered `outcome: 'completed'`. No receipt or invoice for €0.00 (#3511). The
   Members App keeps the refusal, since its flow expects a hosted page to redirect to.
2. The provider payment is created for the **sum of the frozen amounts** (each priced when it
   entered the cart; nothing is re-priced — the conservative default, as a cart Product Set's
   linked purchases are), converted once by `toMinorUnits()`.
3. One transaction: every purchase locked and re-checked (`409 cart_changed` otherwise), one
   `payment_requests` row (`source = 'product_purchase'`, the payer resolved as for any purchase),
   one `product_purchase` Billing Event (no ProductSet; named `Gym - Product` or
   `Gym - Compra dd/mm/yyyy`), one `billing_event_lines` row per purchase, each purchase
   `in_cart` → `pending_payment` and linked through its event junction. The charge type is the
   Products' own when they share one, else none.
4. The webhook's purchase branch completes **every** pending purchase the request reaches
   (`completeProductPurchase()`); a failure or expiry cancels every one, as before.

A purchase a cart Product Set carries is never selected: it is paid by that set's Save & Pay
(#2746).

**The staff checkout takes a method (#3733).** `POST /members/:id/product-purchases/checkout`
accepts `method`, a `base_payment_methods` code judged by `payFlowFor()` exactly as a Draft's
`POST /product-sets/:id/pay` does (`400 unsupported_payment_method`, `409 payment_method_inactive`);
absent is the Members App checkout above, which is also all the member's own `POST /me/cart/checkout`
does. The cart Summary (`GET …/cart-summary`) reports the same `payment_methods` with the same
availability and reasons as the Draft's review (`loadPaymentMethodOptions()`,
`api/src/api/payment-method-options.ts`), so the Admin's one payment modal offers both the same.

| Method | What Pay writes | Purchases |
|---|---|---|
| `members_app` (or none) | steps 1–4 above: a hosted checkout, a `pending` attempt | `pending_payment` until the webhook |
| `cash` / `card` | the same event and lines, one `completed` attempt of method `cash` / `card_terminal`, no provider call, in one transaction; receipt and simplified invoice through `ensurePaidEventDocumentsLater()` (#3511) | `active` in that transaction (`completeProductPurchase()`) |
| `monei` | the attempt (`method = 'provider'`, snapshotted as `monei` through `recordPaymentAttempt()`'s `methodCode`) is written first, then the **payer's** stored token is charged outside any transaction (`409 monei_token_missing` before anything is written when there is none) | settled → `active`; declined → `cancelled`; in flight or no answer → left `pending_payment` for the webhook |

The source stays `product_purchase` for every method, so a webhook delivered later for a token
charge still takes the purchase branch.

### D3. A Product Set's Save & Pay pays the whole cart (#2949 stage 5)

A Product Set's initial charge (`initialCharge()`, so the *Review your changes* amount, Save & Pay
and every `/pay` method take the same figure) adds, beside the set's own lines and its linked
purchases, one line per **standalone `in_cart` purchase of the set's owner** at its frozen amount
(`cartPurchasesForCharge()`, `cartChargeLine()` in `api/src/api/cart-checkout.ts`), and lists them
in `InitialCharge.cartPurchases`. `ensureInitialEvent()` then **joins** exactly those to the set's
initial event (`joinCartPurchasesToEvent()`): each one is locked and re-checked (the owner's, still
standalone and `in_cart`, at the amount charged; `409 cart_changed` otherwise), moved to
`pending_payment` and linked through its `billing_event_{oneoff,session}_snapshots` junction. It is
**never** linked to the Product Set. So one Billing Event and one payment cover the plan, the
recurring Products, the set's own one-time purchases and the standalone ones.

From then on a joined purchase follows the set's checkout, found through the set's events
(`loadJoinedCartPurchases()`):

| The set's checkout | A joined purchase |
|---|---|
| paid (webhook, cash, card terminal) → `activate()` | `active`, with its purchase day and validity (`activateSetPurchases()`) |
| returned to Draft (`returnPendingToDraft()`) or deleted (`cancelInFlight()`) | back to `in_cart`, its event link removed (`releaseJoinedCartPurchases(…, 'in_cart')`) |
| cancelled and kept (`cancelPendingProductSet()`) | `cancelled`, link kept |

`cancelAbandonedPurchases()` skips a purchase whose request's event belongs to a Product Set, so
an expired set checkout returns it to the cart rather than cancelling it. A purchase added to the
cart after Save & Pay is not part of that checkout and stays `in_cart`. Not included, by default:
the Admin assignment card's own Save & Pay (`importAssignmentAsProductSet(…, { pending: true })`
moves the set to Pending Payment before its charge is computed) and the Members App plan choice's
`membership_fee` preview (`includeCart: false`).

**What the cart screens show (#2949 stage 6).** The member's set read (`GET /me/product-sets/:id`,
owner only) reports those purchases as `cart_purchases` (`cartPurchasesForCharge()`: every
standalone `in_cart` purchase while the set is in the cart, the joined ones while its checkout is in
flight), and the *Review your changes* `contracted_items` lists them as one-time Products for the
owner (or the family member they were bought for). Nothing is priced for either read. In the
Members App *Add to cart* writes a standalone purchase (`POST /me/cart/purchases`) and never opens a
Product Set; `apps/member/src/lib/memberCart.ts` decides the cart from the set view plus
`GET /me/cart/purchases`: with a Draft the standalone items join its card and its Save & Pay; with
none they are a cart of their own whose Pay is `POST /me/cart/checkout`; while a set's checkout is in
flight (or staff are still setting a Draft up), a purchase added since is a second card beside it,
paid on its own.

---

## C. Reference

### Data model

All five tables verified against a fully migrated MySQL 8.4 database.

**`payment_requests`** (migration 104) — one row per *attempt to move money*, or per card
verification. Not a ledger: it is the transaction table.

- `amount DECIMAL(10,2)` in **euros**, `currency CHAR(3) DEFAULT 'EUR'`.
- `charge_type_id` — **nullable** since migration 195 (a card verification bills nothing).
- `billing_event_id` — FK `ON DELETE SET NULL`; the link that makes an event's status
  derivable.
- `page_token CHAR(36)` UNIQUE + `page_token_expires` — the hosted page's single-use token.
  On a row still `pending`, `page_token IS NULL` means the page was opened.
- `status` ∈ `pending | completed | failed | expired` (`chk_payment_requests_status`).
- `updated_at` (migration 554, #4123): the transaction's **Last Updated**, the last time its data was created or changed (`DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`, so any write that changes the row moves it, a technical one included). A provider read-back that was received and processed advances it even when nothing changed (`touchProcessedProviderResponse()`, called by `settleFromProviderLookup()`); a lookup that failed or answered for another order leaves it alone. It is not `modified_at` / `modified_by`, which name a business change's actor, and the Billing Event's own timestamps never read it. Shown as *Last Updated* in the Billing Event's Payment Transactions.
- `source` ∈ `admin | customer | billing_run | retry | manual | card_update |
  product_purchase` (`chk_payment_requests_source`, widened by 111, 165, **195** and
  **228**).
- `user_membership_id` — **nullable** since migration 228 (#1121 stage 2): a member's
  product purchase belongs to the member, and under #956 they may hold no plan at all.
  Every reader LEFT JOINs the assignment. `billing_events` has no such column since
  migration 256 (#1325 PR 3d): an event's assignment is its ProductSet chain's
  (`domain/billingEventOwnership.ts`).
- `attempt` (default 1), `notes` — #640.
- `failure_code`, `failure_message` (migration 165, #640; **not failure-only since #4694**): the
  provider's response code and message (MONEI's `statusCode` / `statusMessage`) of the
  transaction's outcome, on success as on failure, each `NULL` when the provider did not send it;
  or, on an attempt whose call never got an answer, #4126's diagnosis. The API serves them as
  `response_code` / `response_message`. A transaction failed when its `status` says so, never
  because it holds a code.
- `consent_given_at` (member's MIT consent), `created_by` / `modified_by` (plain-text actor, #1182; `initiated_by` and `modified_by_user_id` are frozen).

**`payment_methods`** (migration 103) — the stored card, `UNIQUE (gym_id, member_id,
provider)`. `payment_token` + `sequence_id` are the credentials that charge the member and
**never leave the API** (`describeStoredCard()`, `api/src/domain/storedCards.ts`).
`updated_at` (migration 195) is when the card *on file now* was stored; `created_at`'s
default was normalised to `UTC_TIMESTAMP()` in the same migration so the pair share one
clock.

**`payment_token` and `sequence_id` are stored encrypted with a key of the gym's own** (#4688, #4860;
migrations 588 and 610 widen them to `VARCHAR(512)`), so a copy of the database alone gives no usable
credential. Two levels of AES-256-GCM (`domain/paymentTokenEncryption.ts` over the cipher in
`domain/credentialEncryption.ts`): each gym has a random key, stored in `gym_payment_token_keys`
encrypted under the master key `PAYMENT_TOKENS_ENCRYPTION_KEY`, and that key encrypts its cards. A
credential is `v2:` + base64 of IV, tag and ciphertext, bound to its column, gym and member;
`token_key_version` says which of the gym's keys it uses. `infra/gym-payment-token-keys.ts` is the one
place that reads and writes the keys; `api/src/api/payment-token.ts` is what a settlement
(`storeCardCredentials()`) and a charge (`readCardCredentials()`) call. The supplier IBANs have keys
and a master key of their own.

- *A gym gets its key* with its first saved card, or from Cordel → Gyms → [Gym] → Financial Data
  Security → MONEI tokens. Generating it there also encrypts the cards the gym already has.
- *Rotating it* (same screen) encrypts every card again with a new key, reads each one back and
  compares it, and only then deletes the old key, in one transaction: if anything fails, a crash
  included, nothing changes. One card that cannot be read stops it.
- *Older cards keep working.* A value with no `v<n>:` prefix is plain, and a `v1:` token is encrypted
  directly under the master key (#4688). `npm run payment-tokens:encrypt` moves them to their gym's
  key (dry run by default, `-- --execute` to write; `node dist/scripts/encrypt-payment-tokens.js` on a
  VPS). Repeatable; it prints counts only and leaves a card it cannot read as it is.
- *With no usable master key* a card is **not saved**, never in plain text: the payment that brought it
  is settled as always and an error is logged, and the member has to register the card again.
- *Has a saved card* is still `payment_token IS NOT NULL AND payment_token <> ''` in SQL.
- *Credentials that cannot be decrypted* (wrong or missing key, altered, unknown version) are an error
  of that charge: MONEI is not called and no attempt is written. Pay now, the staff cart, Save & Pay
  and the member's saved card answer `503 payment_token_unreadable`; Retry answers 503. The
  nightly run counts the event in `failed` (and `tokenUnreadable`) and leaves it as it was, so it
  uses up no retry, pauses nothing and is charged on the next run that can read the card.
- *Rolling back:* an API image from before #4860 cannot read a `v2:` card and charges nothing with it;
  one from before #4688 would send the encrypted value to MONEI, so never deploy one. Migration 610's
  `down` refuses while a card uses its gym's key.
- *Losing or changing the master key* makes every gym's key unreadable, so every member enters their
  card again. The rotation replaces a gym's key, not the master key, which has no rotation. A database
  backup from before a rotation still holds the old key, encrypted.

**`billing_events`** (migration 008) — the append-only ledger **of the past only**. It has
no status column: an event's status is its latest linked transaction's, falling back to the
event type (`deriveBillingEventStatus()`, `api/src/domain/billingEventStatus.ts`).

- `name VARCHAR(255) NULL` (migration 428, #2940) — the event's generated name, written once by
  its writer through `api/src/api/billing-event-name.ts` over `domain/billingEventName.ts`
  (`Initial Engagement`, `<Gym> - <Item>`, `<Gym> - Compra dd/mm/yyyy`, and since #3727 a scheduled
  obligation's `<Gym> · <Month> · <Product or Plan>` for one charging line or
  `<Gym> · <Month> · N Services` for several, N counting the lines that charge something, each
  once; the month in the request's locale, English outside one). A purchase-linked event takes
  its purchase's name (#3287). Nothing prices, settles or invoices from it — it is also the
  provider's payment description (#3727, below) — and
  an event written before it (or by a writer that names nothing: adjustments, manual appends,
  card verifications) holds NULL and is shown as before.
- `event_type` ∈ `charge_created | payment_recorded | status_changed | adjustment |
  recurring_payment | failed_billing | waived_billing | product_purchase | card_verification`
  — `billing_events_event_type_check`, current definition in **migration 247**.
  `status_changed` is history only: nothing writes it since #1325 PR 3 (migration 252 moved
  the existing rows into `audit_logs`), a transition is an audit row. A new type goes in **two** places: the writer
  *and* that CHECK, or the INSERT fails and takes the run's transaction with it.
- `source` ∈ `admin | system | employee | customer | provider`.
- `receipt_number` + `receipt_issued_at` — see [Receipts](#receipts).
- `previous_status`/`new_status` are the retired `status_changed` row's columns (unused now).

**Future rows are never persisted.** Three surfaces project the gym-wide future on read,
each pricing every projected date through the same resolver the run uses:

| Surface | File |
|---|---|
| `GET /payments/billing-events` — a rolling 5-date window per active assignment, `type: 'virtual'`, `status: 'scheduled'`, each amount priced for its own date | `api/src/api/payments.ts:310-395` |
| `GET /payments/dashboard/summary` — `scheduled_next_month` (#4453: persisted `scheduled` obligations billed next month; the forecast is not counted) | `api/src/api/payments-dashboard.ts` |
| `GET /me/membership` — `upcoming_payments` | `api/src/api/me.ts:1453` |
| `GET /me/billing-event-forecast` — the member's own Billing Event Forecast, one group per future billing date (#1123) | `api/src/api/me-billing-forecast.ts` |

One further projection is scoped to one record rather than the gym:
`api/src/domain/planExampleTimeline.ts` projects a *Membership Plan's* own Example timeline
(#485, reshaped by #818 — one row per billing period of the Plan's cadence, each classified by
`classifyPlanDurationPeriod()`, and deliberately promotion-free). An Assigned Plan's own Billing Events view
(`api/src/domain/assignedPlanBillingEvents.ts`, #511 stage 3) is not one: since #854 it only
tags and filters the persisted `billing_events` ledger. Both are pure and unit-tested.

**`billing_run_log`** / **`recurring_booking_run_log`** (migration 193) — **histories**,
one row per run: `run_date DATE`, `status`, `started_at`, `finished_at`, and each job's own
counters (`processed, succeeded, failed, waived` / `processed, created, skipped, failed,
notified`). Both deliberately have **no `gym_id`** (migration 111's exception): a nightly
run is a system-wide job, not tenant data. `status` ∈ `in_progress | completed | failed`
(`chk_<table>_status`).

**`member_products`** (migration 228, #1121 stage 2) — one row per Product a **member**
bought from the Members App. A snapshot of what was bought (`product_name`,
`product_type`, `billing_frequency`, `units`, `amount` **VAT-inclusive**, `currency`,
`tax_rate_percent`) beside `product_id`, the link to the live Product — #635 §16's rule one
table over, so a Product renamed, repriced or retired afterwards moves nothing about a
purchase already made.

- `status` ∈ `pending_payment | active | cancelled` (`chk_mprod_status`). "Available" is
  the **absence** of a row; `cancelled` is where a purchase whose payment failed or expired
  goes, which is also what frees the key below so the member can try again.
- `pending_purchase_key` — a VIRTUAL generated column, UNIQUE, non-NULL only while the row
  is `pending_payment`: one checkout in flight per (member, Product), so a double-tapped
  Buy cannot produce two. An `active` purchase deliberately does **not** block a second
  one — nothing in `products` says an item may be bought once.
- `payment_request_id` UNIQUE (FK `ON DELETE SET NULL`) and `billing_event_id` — one
  purchase per payment, which is what makes the webhook idempotent.
- `created_by_name`/`created_by_type` — #799's actor snapshot; `member` for a self-service
  purchase.
- FK to `products` is **RESTRICT**: a purchase is the record of money that moved, so a
  Product may not be hard-deleted under it (the catalogue's own removal is a soft delete).
- `amount` is always **what was charged**. Where a Promotion was applied that is the
  discounted figure, and the regular price it was discounted from lives on the application
  below — so there is no second money column here and no "was it discounted?" flag.

**`member_product_promotions`** (migration 229, #1118) — the Promotion a member applied to a
purchase, frozen. The sibling of the three `user_membership_promotion_*_snapshot` tables and
for the same reason (#635 §16): `promotion_name`, `benefit_action`, `benefit_value`,
`duration_cycles` and both amounts (`regular_amount`, `final_amount`, VAT-inclusive) beside
`promotion_id`, the link to the live Promotion.

- `UNIQUE (member_product_id)` — **at most one Promotion per purchase**. §4/§5/§13 all speak
  of *the* Promotion on a Product, so the rule is the database's rather than the route's and
  a retry or a second caller cannot stack one.
- `chk_mprodp_action` / `chk_mprodp_value` mirror migration 203's **Promotion-side** pair (all five
  actions, the same value rule): an application is read in the Promotion's own option set,
  never a Plan's, or a `fixed_discount` would normalize away and the Admin would quote the
  full price for a line the member was promised at another one.
- `chk_mprodp_amounts` — both non-negative and `final_amount <= regular_amount`. It is
  deliberately a **superset** of the one writer's rule (an offer is only ever made where it
  prices the Product lower than its own price and above nothing), as is the action CHECK: the
  narrow rule lives in the loader, where it can change without an `ALTER`, and tightening
  either would foreclose a later free-grant path or break the exact mirror of 203 the
  vocabulary rests on. Migration 229's header carries the argument.
- `duration_cycles` is **nullable**: only a Periodic grant's quantity is a Duration (#1135),
  and a one-off Product has no billing cycles to express one in (#1118's `Q5`).
- FK to `promotions` is **RESTRICT** (a Promotion's own removal is a soft delete), to
  `member_products` **CASCADE** (a purchase and what it was priced under are one record).

**`receipt_sequences`** (migration 114) — `PRIMARY KEY (gym_id, year)`, `last_seq`. The
gapless per-gym, per-year counter behind a receipt number.

#### Receipts

A receipt ("factura simplificada") is issued for money **actually received**, and there is
exactly one implementation of that rule: `isReceiptableEvent()`
(`api/src/domain/billingEventStatus.ts`, #787). The event type must be one of
`payment_recorded | recurring_payment | failed_billing` **and**
`deriveBillingEventStatus()` must say `paid`. A `waived_billing`, an `adjustment`, and
anything failed, expired or pending are refused. There is no second eligibility check and
none on the `GET` routes — a `receipt_number` can only exist if the predicate already
allowed it.

The number comes from `issueReceiptNumber()` (`api/src/domain/receiptNumbers.ts`) and
nowhere else. It reads the event `FOR UPDATE` before spending anything, so one payment can
never burn two numbers; the format is `<year>-<4-digit seq>`, and the year is the one the
receipt is *issued* in. Callers: `POST /payments/:id/receipt` (on demand), the
nightly run (per settled charge) and, since #3511, `ensurePaidEventDocuments()` on every
payment completion and in the nightly reconciliation.

### Assigned Plan status model

`STATUSES` and `ALLOWED_TRANSITIONS` in `api/src/api/user-memberships.ts`, and the
`user_memberships_status_check` CHECK (current definition: migration 234):

```
draft ──► pending_payment ──► active ◄──► paused
  └──────────┴─────────────────┴───────────┴──► cancelled
expired (assign-new-plan's own supersede on pre-#1108 rows)
```

An assignment is **`draft` from creation** (#1108 stage 1) — all three insert paths write
`ASSIGNMENT_CREATION_STATUS` — and `POST /user-memberships/:id/activate` is the one
transition that commits it (A2b). A Draft bills nothing, cannot be booked on, is not the
member's enrollment status and is excluded from the member's own reads; it *is* fully
editable and it *is* projected, so the Assigned Plan card's Billing Event Forecast answers
what committing it would bill (#1108 §5 / Q3).

`draft` is deliberately **outside** `LIVE_ASSIGNMENT_STATUSES` (#1108 Q2), so a member may
hold one Active plan and one Draft replacement at once — which is what makes a replacement
configurable before it is committed — and migration 213's UNIQUE index needs no change,
because `active_member_key` is `IF(status = 'active', member_id, NULL)`. The index still
backstops the commit, since the `draft → active` UPDATE populates that column.

Once active, the first payment is collected as A3–A6 describe. Nothing about it moves
`um.status`: the webhook's `completed` branch stamps `next_billing_date`, and the nightly run
skips the assignment until a card is on file.

#511 stage 1 (migration 148) had added two pre-activation statuses, `draft` and
`awaiting_payment`, with a **Submit** action (`POST /user-memberships/:id/submit`,
`draft → awaiting_payment`) — but no insert path produced them and no payment path moved a
row on to `active`, so they were unreachable, and an `awaiting_payment` row written by hand
would have been configurable and closeable but never activatable or payable. #786 retired
them: the route, the Submit menu item, the dates-and-discount Edit form that only those two
statuses could open, the `draft` Billing Events projection (its pure
`projectDraftBillingEvents()` / `computeMembershipFeePriceAt()` followed in #854), and every
status list that named them are gone, and migration 198 narrowed the CHECK back to four
values. That migration **refuses to run** while any row still holds a retired status, rather
than guess what the row should become.

**#1108 stage 1 brought `draft` back** — with the insert paths and the commit transition that
make it reachable, which is exactly what 198 said was missing — and left `awaiting_payment`
and `/submit` retired. Migration 227 is that widening; its `down` refuses to run while any
row holds a status the narrow CHECK would refuse, for 198's reason, so roll the application
half back first — every assignment path now writes a Draft, which makes that refusal the
ordinary outcome of rolling back out of order rather than a pathological one. #1108's second
pre-activation state is **Pending Payment**, and it is stage 2's: it arrives with the Save &
Pay transaction that produces it rather than as a value nothing can write for a second time.

> **Decisions (2026-09-27, #786)** — change them here if they turn out wrong:
> - Retired rather than wired: an assignment is `active` from creation and the first payment
>   is collected afterwards. Plan-gated booking (`activity-eligibility.ts`, `um.status =
>   'active'`) is therefore available before the first payment clears, as it always was.
> - No pre-activation step replaces **Submit**: there is no "prepare, then activate" flow.
> - Re-introducing a payment gate before activation later is a schema widening (the CHECK,
>   `STATUSES`, `ALLOWED_TRANSITIONS`) plus an activation write in the webhook and manual
>   payment paths — its own ticket, not a revert of this one. **That ticket is #1108**, whose
>   stage 1 did the widening (migration 227) and put the activation write in one explicit
>   route; the webhook and manual-payment half is its stage 2.

> **Decisions (2026-10-07, #1108 stage 2)** — change them here if they turn out wrong:
> - **Pending Payment is `pending_payment`** (migration 234), written only by
>   `POST /user-memberships/:id/save-and-pay`; `awaiting_payment` stays retired.
> - **The one-plan rule is asked at Save & Pay and performed at activation.** The 409 and
>   the `confirm` are Save & Pay's, so staff confirm the replacement before the member pays;
>   the supersede runs when the payment is confirmed, with that confirmation taken as given.
>   Nothing is cancelled while the payment is outstanding.
> - **A Draft that owes nothing activates immediately** from Save & Pay — there is no
>   payment to wait for, and a pending state nothing can confirm would strand it.
> - **The forecast is not pre-persisted as Billing Events.** The ticket's "consolidate the
>   simulation into real Billing Events" is read as the invariant it names — the real events
>   must match the simulation — which holds by construction because the Billing Event
>   Forecast is the same engine the nightly run prices from (#635 stage 12); writing two
>   cycles of future events into the ledger would be a second record of one fact for the run
>   to reconcile, and is not done. The ledger stays what was charged.
> - **A cash first payment stamps no `next_billing_date`** and stores no card: a cash
>   member has nothing for the nightly run to charge, exactly as a cash member had before.
> - **`POST /:id/activate` stays**, API-only (the card offers Save & Pay): a commit with no
>   payment around it, for a free plan or a staff shortcut, over the same `commitAssignment()`.

> **Decisions (2026-10-06, #1108 stage 1)** — change them here if they turn out wrong:
> - A Draft is **not** the member's Membership Plan: it is outside
>   `LIVE_ASSIGNMENT_STATUSES`, so one Active plan and one Draft replacement is a legal
>   state, and #956's check runs on the commit instead of on the four insert paths.
> - A Draft is **not bookable**: `activity-eligibility.ts`'s `um.status = 'active'` gate is
>   unchanged, which *is* a change in behaviour — an unpaid assignment was bookable from
>   creation under #786.
> - The Draft's projection is the Assigned Plan card's existing **Billing Event Forecast**;
>   no fourth section and no new name (#1108 Q3).
> - A Draft nobody commits does **not** expire (Q1a): staff discard it through
>   `POST /:id/close`, which is warning-free because a Draft has no ProductSet
>   and so no obligation.

`expired` is reached only by `assign-new-plan`'s supersede logic, never by request.

**Back to `active` (#790, retired by #1325 PR 3c).** `POST /user-memberships/:id/reactivate`
and a `status` flip through `PUT /user-memberships/:id` flip the status and nothing else:
there is no stored billing date to walk forward and no dunning pair to clear. **A pause is
still not a debt** — a ProductSet's obligations are its persisted scheduled events, and the
nightly run charges only the events of an `active` set that are due; what fell due while the
assignment was paused is not collected in a catch-up.

### Provider layer

`api/src/payments/`:

| File | What it is |
|---|---|
| `provider.ts` | the `PaymentProvider` interface: `createPaymentRequest`, `createCardVerificationRequest`, `parseWebhook`, `executeRecurring` |
| `types.ts` | the param/result shapes; both amount-carrying ones document minor units |
| `money.ts` | `toMinorUnits()` |
| `index.ts` | `getPaymentProvider()` (cached, env-driven), `SUPPORTED_PAYMENT_PROVIDER_KEYS`, `describePaymentDeployment()` |
| `providers/monei/` | `client.ts` (raw `Authorization` header, not Bearer; `MONEI-Account-ID` for Connect), `index.ts` (the adapter), `webhook.ts` (HMAC + status map), `types.ts` |

**Environment** (all config is env-only; no credential is ever stored in the database):

| Var | Used by |
|---|---|
| `PAYMENT_PROVIDER` (default `monei`) | `getPaymentProvider()` |
| `MONEI_API_KEY`, `MONEI_WEBHOOK_SECRET` | required — `getPaymentProvider()` throws without either |
| `MONEI_ACCOUNT_ID` | optional; needed because this is a MONEI Connect partner account |
| `PAYMENT_ENV` | informational, reported by `describePaymentDeployment()` |
| `PAYMENT_PAGE_URL` | builds the `checkoutUrl` (default `https://pay.vdicube.com`) |
| `PAYMENT_OK_URL`, `PAYMENT_KO_URL` | the hosted page's return URLs — **no locale segment** (`https://members…/payment/success`, not `/es/payment/success`), §A4 (#1081) |
| `PAYMENT_NOTIFICATION_URL` | the `callbackUrl` Monei posts the webhook to — the **payment app's** relay since #1083 (`https://pay.…/webhooks/payment`), not the API |
| `TRUST_PROXY_HOPS` | optional (default 1) — proxies in front of every route, `trustProxyHops()` |
| `PAYMENT_WEBHOOK_RELAY_HOPS` | optional (default 0) — the *further* hop `/webhooks/payment` sits behind once the payment app relays it; `paymentWebhookClientKey()`, §A5 (#1083) |
| `INTERNAL_JOBS_SECRET` | every internal job route (`/billing/run`, `/billing/cleanup`, `/billing/maintain-window`, `/recurring-bookings/run`, `/booking-reminders/run`, …; one secret since the old per-group trio was merged) |
| `PAYMENT_REQUEST_ABANDONED_HOURS` | optional (default 24, floored at 1) — `abandonedRequestHours()`, §B8 |
| `RUN_FRESHNESS_THRESHOLD_HOURS` | optional (default 26, floored at 1) — `runFreshnessThresholdHours()`, `GET /health/runs` (#782) |
| `INTERNAL_RUN_RATE_LIMIT_MAX`, `INTERNAL_RUN_RATE_LIMIT_WINDOW_MINUTES` | optional (default 10 per 15 min, values below 1 ignored) — failed-secret budget per IP on the three internal run routes, §B1 (#783) |
| `INTERNAL_RUN_RELAY_HOPS` | optional (default 0) — the *further* hops the four internal run routes sit behind once the workflows post to the admin app's `/api/internal` relay; `internalRunClientKey()`, §B1 (#1086) |

The `payment_providers` catalogue (#636, `api/src/api/payment-providers.ts`) names **which**
adapter a gym uses (`gyms.payment_provider_id` → `provider_key`), never how to authenticate
as it. Every insert into `gyms` must set that column (NOT NULL since migration 175).

#### Card replacement is not a payment (#788)

`createCardVerificationRequest()` deliberately takes **no amount**; the Monei adapter sends
`amount: 0` + `transactionType: 'VERIF'` + `generatePaymentToken: true` + `sequence: { type: 'recurring' }` (without it MONEI returns no `sequenceId`, and no card is stored). The
`payment_requests` row it writes exists only to carry the page token and the provider order:
`source = 'card_update'`, `amount = 0.00`, `charge_type_id` **NULL**. It is therefore not a
financial row, and every surface that reads `payment_requests` as money excludes it. The
pure rules live in `api/src/domain/storedCards.ts` (including `cardRemovalBlock()`: removal
is refused while any assignment is `active`/`paused` with a `next_billing_date`, because the
run skips a card-less assignment *silently*); the provider call, insert and reads live in
`api/src/api/card-updates.ts`.

**The payment's description is the purchase's name** (#3288). A checkout that charges a Purchase (a Product Set's Save & Pay, a standalone cart checkout, a direct one-time purchase, and any retry raised on such a checkout's Billing Event) sends the purchase's canonical name (`purchases.name`, e.g. `Gym Name - Compra - 23/11/2026 11:56`) as the provider's `description`, the very string its Billing Event carries (#3287). Where the purchase is created inside the checkout's transaction (a split-off cart, a direct purchase), the name is planned before the provider call (`planCheckoutPurchase()`) and the transaction refuses with `409 cart_changed` if the purchase it ends up charging is named otherwise. **Since #3727 every attempt on a Billing Event sends that event's name** (`paymentDescriptionForEvent()` in `api/src/api/purchases.ts`, which is the purchase's name for a purchase-linked event): the nightly run's recurring charge and staff Retry (`ExecuteRecurringParams.description`, MONEI's `description` on `POST /payments`), the Admin's stored-card Save & Pay, Pay now, a staff- or member-raised payment request and a Pending Payment set's checkout (the open initial event's name). Only an event with no name (written before #2940) falls back to the generic description (`Membership fee`). The card-statement `descriptor` (25 characters at most, MONEI) is a different field and is not sent.

### Money rules

Stated in full in `docs/constraints/billing-and-payments.md` and `docs/constraints/plans-and-products.md`; linked here so one page can point at all of them.

- **Minor units at the provider boundary only** (#773, `docs/decisions.md` §17). Every
  caller of `createPaymentRequest()` and `executeRecurring()` converts through `toMinorUnits()`; everything on our side —
  `membership_fee_price`, `billing_events.amount`, `payment_requests.amount`, what
  `resolveMembershipFee()` returns — is a decimal number of euros. A test of a provider
  call asserts the `amount` the stub received (`api/src/test/payments-money.test.ts`).
- **One fee resolver.** `resolveMembershipFee()` and nothing else; the shared entry point is
  `api/src/api/membership-fee-pricing.ts` (`priceMembershipFeeOn`, `currentMembershipFee`,
  `FEE_ASSIGNMENT_COLUMNS`). No stored, promotion-discounted price column may be
  reintroduced.
- **Snapshot, not live catalogue.** Billing reads the Assigned Plan snapshot for an
  assignment that already exists; the cadence comes from `ASSIGNMENT_CADENCE` and therefore
  **LEFT** JOINs `billing_policies`.
- **Promotion snapshots.** A Promotion already applied to an assignment is priced from that
  application's own snapshot, never a live join.
- **Billing & Duration is the Plan's only billing section** since #635 stage 13
  (migration 189).
- **An initial charge's lines state their tax** (#2947). `initialCharge()` gives every line its rate
  and net (`domain/initialChargeTaxes.ts`): a Membership Fee its plan's effective rate, a Product its
  own, a cart purchase its frozen one, anything else the gym's system rate (the rate
  `invoiceLineTaxes()` falls back to). The net is split from the line's final, VAT-inclusive amount;
  the amount itself is the engine's and is never changed.
- **A plan's Individual benefit is charged per covered member** (#3750). On a Draft's plan snapshot
  an Individual Product is one line per covered member at the Plan's configured quantity, so a
  *Locker × 1, €10/month* on a plan covering two members bills two lockers (€20); a Family/Shared
  Product is one line at its configured quantity whatever the members covered (a catalogue-Mandatory
  Shared one included, no longer multiplied as under #1187). The engine is unchanged: it bills the
  lines it reads. A plan committed before the change keeps the lines it was agreed with; the
  Membership Fee's own scope (#2834) is untouched.
- **A Promotion's grant on a plan follows the Product's Sharing Type** (#3752). On an Individual
  Product held as one line per covered member, each member's line takes a Promotion's one-off or
  session grant whole: a grant waiving 1 of a *Locker × 2* on a Duo waives one locker for each member
  (€20 + €20), where #2657 stage 3 had pooled the grant across the lines (€0 + €40). A periodical
  grant already covered each member line; a Family/Shared line still takes the grant once. An item
  only a Promotion grants is unchanged. Nothing is stored: the engine prices the persisted lines it
  reads, so already persisted Billing Events are untouched and a committed plan's later obligations
  follow the rule when they are generated.

### Observability today

| What exists | Where |
|---|---|
| `billing/run: complete` with the counters, plus per-assignment `info`/`warn`/`error` lines | Pino → journald → Alloy → Grafana Cloud Loki (`infra/alloy/config-corback.alloy`) |
| A red workflow + GitHub notification on `failed > 0`, an unreadable body, or a non-2xx | `.github/workflows/billing-run.yml` (#778) |
| One row per run with counters and status | `billing_run_log` (#780) |
| Staff ledger with a `failed` filter, and per-event transactions | Payments → Billing Events |
| Money cards: scheduled next month, failed / overdue, collected last month | `GET /payments/dashboard/summary` (#674, #4453) |
| Billing Events of a month by status, debt by age, net money collected by method and by type | `GET /payments/dashboard/monthly-status`, `/debt-aging`, `/revenue` (#4912) |
| Per-member badge | `GET /members` → `payment_status` |
| When each nightly run last **completed**, and whether that is overdue | `GET /health/runs` (#782) — unauthenticated, read by two Grafana Cloud alert rules (below, #872) |
| Users being answered **HTTP 429** by the API, and Clerk's Backend API rate-limiting the API | Two Grafana Cloud rules in folder **Gymdesk**, group `api-availability` (every 1 min, created 2026-10-11 by hand like the freshness ones): *users are getting 429 from the API* (`warning`, Loki `sum(count_over_time({service_name="fitness-api"} \|~ "statusCode\\\\?\":429" [5m])) or vector(0)` > 0) and *Clerk is rate-limiting the API* (`critical`, `\|= "ClerkAPIResponseError: Too Many Requests"` > 0). Both `No data → OK`, `keep_firing_for 10m`, routed to `gymdesk-dev`. |

**What does not exist:** an in-app staff alert for failed payments awaiting action (#779)
and any member notification of a failed internal
charge (decision 2026-09-26: internal only).

#### Run freshness — `GET /health/runs` (#782)

Every other signal above needs a run to have *happened*: a day on which GitHub never fired the
cron writes no log line, no run-log row and no red workflow. `GET /health/runs` turns that
absence into something an alert outside GitHub can see:

```json
{
  "billing":            { "last_completed_at": "2026-09-27T06:00:41.000Z", "age_hours": 3.2, "stale": false },
  "recurring_bookings": { "last_completed_at": "2026-09-27T06:10:05.000Z", "age_hours": 3.0, "stale": false }
}
```

- `last_completed_at` is the latest `finished_at` of a `status = 'completed'` row in
  `billing_run_log` / `recurring_booking_run_log` (`lastCompletedRun()`,
  `api/src/infra/run-log.ts`). A `failed` or `in_progress` row never counts, and the second
  daily attempt's `already_completed_today` answer writes no row — correctly, the earlier run
  is the one that completed.
- `stale` is `age_hours > RUN_FRESHNESS_THRESHOLD_HOURS` (default **26**, floored to whole
  hours, below 1 ignored — `runFreshnessThresholdHours()` / `evaluateRunFreshness()` in
  `api/src/domain/runFreshness.ts`, pure and unit-tested). A log that never completed a run
  answers `last_completed_at: null` and `stale: true`.
- **200 whenever the database answers**, stale or not — the alert rules read `stale`. **503**
  only when the run logs cannot be read.
- **Unauthenticated**, and it returns nothing else: no counters, no gym, no member.
- **Outside `/billing/`** on purpose: `/billing/` is the internal-run surface (shared secret plus its
  own rate limiter), which a Grafana Cloud alert must not share. The global API rate limiter
  (500 requests / 15 min per IP) applies; one request per rule every 5 minutes is far below it.
- **Read through the admin app** since #1166: `GET https://admin.vdicube.com/api/health/runs`
  relays to this route at `CORDEL_FITNESS_API_URL` (one path, no headers forwarded, the API's
  own status and body; 500/502/504 of its own when it cannot ask), so Grafana needs no public
  API once #1087 closes `api.vdicube.com`. Behind the relay the limiter keys on the admin app,
  the bucket `/api/proxy` already shares.

**Grafana Cloud setup (manual, not provisioned from the repo — configured 2026-10-06, #872):**

> On 2026-12-27 the folder and its two rules were no longer in the stack; only the
> `gymdesk-dev` contact point and the Synthetic Monitoring check remained. That day the folder
> and a pair of rules for **`pro`** were created (#3901): group `run-freshness-pro`, every 5 min,
> on `https://fitness.cordel.tech/api/health/runs`, uids `gymdesk-pro-billing-run-stale`
> (`critical`) and `gymdesk-pro-recurring-bookings-run-stale` (`warning`), label
> `environment=pro`, everything else as described below. The `dev` pair has not been created
> again. In the Infinity query leave *summarize* empty: naming the computed column there fails
> with `unsupported format`.
>
> GitHub fires the billing run hours late (06:00 UTC runs between about 12:00 and 15:00), so two
> runs can be more than 26 h apart, as on 20–21 December 2026 (26.9 h). An alert that resolves
> the same afternoon is that delay; one still firing in the evening is a run that did not happen.
>
> **Availability of `pro`** (2026-12-27): same folder and contact point, group `availability-pro`,
> every 2 min, all `critical`.
>
> | Rule (uid) | Fires when |
> |---|---|
> | `gymdesk-pro-members-app-down` | `https://members-fitness.cordel.tech/es` does not answer its page for 5 min |
> | `gymdesk-pro-payment-page-down` | `https://pay-fitness.cordel.tech/` does not answer its page for 5 min |
> | `gymdesk-pro-api-5xx` | the API logged 3 or more answers with a 5xx status in 10 min |
>
> The two page rules read the page as CSV lines in Infinity and count the expected one through
> *Filter expression* (the plain filters are ignored there); no line, a non-2xx answer or no
> answer all alert. The 5xx rule must not ask for `request completed`: pino-http logs a failed
> request as `request errored`. The Admin, the API and the database are covered by the freshness
> rules, which read through all three. Nothing alerts on a failing sign-in or on MONEI refusing calls.

- Stack `maroonyogurt3482`, folder **Gymdesk** (uid `gymdesk`), rule group `run-freshness`,
  evaluated every **5 min**.
- Two Grafana-managed alert rules, one per run, each a single **Infinity** query
  (`grafanacloud-infinity`, backend parser) on `GET https://admin.vdicube.com/api/health/runs`
  (the admin relay, #1166 — repointed from `api.vdicube.com` on 2026-10-06) with
  root selector `billing` or `recurring_bookings`, the `stale` field as a boolean column and a
  computed column `stale ? 1 : 0`, followed by a threshold `> 0`:

  | Rule (uid) | Severity |
  |---|---|
  | *Gymdesk: nightly billing run is stale* (`gymdesk-billing-run-stale`) | `critical` |
  | *Gymdesk: recurring bookings run is stale* (`gymdesk-recurring-bookings-run-stale`) | `warning` |

- Pending period **10 min**; **No data → Alerting** and **Error → Alerting**, so a 503, a
  timeout or an unreachable host fires the same alert as a stale run — the summary says so.
- No `notification_settings` of their own: the default notification policy routes them to the
  `gymdesk-dev` contact point (email to Xavier and Oscar), group wait 30 s, repeat 4 h.
- Verify by copying a rule with the computed column inverted (`stale ? 0 : 1`), a 1-minute
  group and `notification_settings.receiver = empty`: it fires on the next evaluation and
  resolves once the column is put back (done 2026-10-06). Changing
  `RUN_FRESHNESS_THRESHOLD_HOURS` in the GitHub environment does nothing: `deploy.yml` does
  not forward it, so the API always runs on the 26 h default.
- A **Synthetic Monitoring** check, `gymdesk-run-freshness-dev` (HTTP, every 15 min, 2 probe
  locations, folder *Grafana Synthetic Monitoring*), also polls `/health/runs`: it feeds the
  stack's built-in *Failed Checks [30m]* rule and the check's uptime page. It was left on
  `https://api.vdicube.com/health/runs` when the Alerting rules were repointed, so it sat
  firing with 0% uptime once the API host stopped answering; repointed to
  `https://admin.vdicube.com/api/health/runs` on 2026-10-09 (#1166). Any new Grafana check
  against this endpoint uses the admin host, never `api.vdicube.com`.

> **Decisions (2026-09-27, #782)** — change them here if they turn out wrong:
> - Option (b): a DB-backed freshness endpoint read from Grafana Cloud — not a Loki query on the `billing/run: complete` log line and not a GitHub-scheduled
>   check, because a GitHub-hosted check shares GitHub's failure modes, which are exactly
>   what this alert exists to catch.
> - The endpoint is unauthenticated at `GET /health/runs`, outside `/billing/`, so the internal-run
>   secret and rate limiter never apply to the prober and no internal secret is handed to Grafana. It leaks one timestamp per internal job and nothing tenant-scoped.
> - One endpoint for both runs, default threshold 26 h (a daily run plus the 06:00/10:00
>   UTC spread), configurable through `RUN_FRESHNESS_THRESHOLD_HOURS`.
> - Grafana (alert rules, contact point) is configured by hand, not provisioned from the
>   repo — nothing in `infra/` provisions Grafana today (#872 Q1: UI).
> - (#872, 2026-10-06) The rules query the endpoint through the Infinity data source rather
>   than a Synthetic Monitoring check: one rule per run gives each its own severity, which a
>   single check asserting both flags cannot, and there is no probe to keep alive. It still
>   runs from Grafana Cloud, never from GitHub.

### Manual test runbook

Exercises A and B end to end against Monei **test** keys with throwaway data. This is the
script for the joint fake-user test. Read `⚠️` items before starting.

⚠️ Never run this against a database holding a real gym: step 8 writes
`user_memberships.next_billing_date` by hand, and step 9 charges **every** assignment the
run finds due, not only yours.

**0. Prepare**

```bash
npm run db:up && npm run db:migrate
cp api/.env.example api/.env     # then fill in the values below
```

In `api/.env`: `MONEI_API_KEY` and `MONEI_WEBHOOK_SECRET` from the Monei **test** account,
`MONEI_ACCOUNT_ID` if the key is a Connect partner key, and any
`INTERNAL_JOBS_SECRET` you like. `PAYMENT_NOTIFICATION_URL` must be a URL Monei can
reach — use a tunnel (`cloudflared tunnel --url http://localhost:3000`) and point it at
`/webhooks/payment`, or skip the hosted page entirely and drive the webhook by hand
(step 7b). Nothing relays locally: #1083's relay is a block of the payment *container's*
nginx config, and local development runs no such container, so the tunnel still points at
the API's own route and `PAYMENT_WEBHOOK_RELAY_HOPS` stays unset.

```bash
npm run dev:api      # :3000
npm run dev:admin    # :8081
npm run dev:member   # :8082
```

Register the tunnel URL as the webhook endpoint in the Monei test dashboard, subscribing to
**charge** events.

**1. A gym, a member, a Plan.** In the admin app: create the gym (or use the seed), then
Members → New, then Financials → Plans → New with a price and a Billing & Duration
frequency (e.g. `1 month`). Leave Free/Pre-paid/Bonus at 0 for the happy path.

**2. Assign the Plan.** Members → the member → Membership Plans → Assign. Verify:

```sql
SELECT id, status, starts_at, next_billing_date, membership_fee_price
FROM user_memberships WHERE member_id = <id>;
```

Expect `status = 'active'`, `next_billing_date` **NULL**, and a frozen
`membership_fee_price`. Also expect one `status_change` row in `audit_logs` for the assignment.

**3. Raise the payment request.** Either the staff route (Payments → the member → request a
payment) or, signed in as the member on :8082, the member's own **Start payment**. Verify a
`pending` `payment_requests` row with the right `source`, a `page_token`, and — for the
member route — a non-NULL `consent_given_at`. `checkoutUrl` is in the response.

**4. Pay.** Open `checkoutUrl`. Tick consent, enter a Monei **test card** that succeeds, and
complete 3DS.

**5. Assert the completed path.**

```sql
SELECT status, completed_at, billing_event_id FROM payment_requests WHERE id = <pr>;
SELECT event_type, amount, source FROM billing_events WHERE id = <billing_event_id>;
SELECT card_brand, card_last4, updated_at FROM payment_methods WHERE member_id = <id>;
SELECT next_billing_date FROM user_memberships WHERE id = <um>;
```

Expect `completed`; a `payment_recorded` event with `source = 'provider'` carrying the same
amount, back-linked both ways; a `payment_methods` row; and `next_billing_date` =
`starts_at + cadence` for a `starts_at` of today or later.

With a back-dated `starts_at`, expect instead the first `starts_at + n·cadence` **after**
today (#790) — never a date in the past — and the next run to charge nothing for it.

**5b. Settled without the webhook (#2087).** Repeat 3–4 with `PAYMENT_NOTIFICATION_URL`
pointing at a URL that does not answer (or the tunnel stopped). Expect the request to be
`completed` and the plan active the moment the page redirects, and the API log to carry
`Payment settlement: completed` with `via: "confirm"`. With a 3DS card, expect the same line
when the Members App's success page loads, and check that MONEI's `completeUrl` redirect
carries the payment `id` in its query — the return page confirms with it. Restore the
notification URL and let MONEI retry: the webhook logs `already processed, skipping`.

**6. Declined first payment.** Repeat 3–4 with a Monei test card that **declines**. Expect
the request to end `failed` and — correctly — **no** `billing_events` row at all, which is
why a failed first payment is invisible to the staff ledger (#779 Q2).

**7b. Driving the webhook by hand** (no tunnel). Sign the body yourself:

```bash
BODY='{"id":"evt_1","type":"charge.succeeded","objectType":"charge","objectId":"ch_1","accountId":"acc_1","livemode":false,"createdAt":0,"object":{"id":"ch_1","orderId":"<provider_order>","status":"SUCCEEDED","paymentToken":"tok_test","sequenceId":"seq_test","paymentMethod":{"card":{"last4":"4242","brand":"visa"}}}}'
T=$(date +%s)
SIG=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$MONEI_WEBHOOK_SECRET" -hex | sed 's/.*= //')
curl -sS -X POST http://localhost:3000/webhooks/payment \
  -H "MONEI-Signature: t=$T,v1=$SIG" -H 'Content-Type: application/json' -d "$BODY"
```

Take `<provider_order>` from the `payment_requests` row. A bad signature must answer `400`
with nothing written.

**8. Make the cycle due.**

```sql
UPDATE user_memberships SET next_billing_date = UTC_DATE() WHERE id = <um>;
```

**9. Run the nightly charge.**

```bash
curl -sS -X POST http://localhost:3000/billing/run \
  -H "X-Internal-Secret: $INTERNAL_JOBS_SECRET"
```

Expect `{ processed: 1, succeeded: 1, failed: 0, waived: 0, paused: 0, receipts_issued: 1 }`,
then:

```sql
SELECT be.event_type, be.amount, be.receipt_number FROM billing_events be
  JOIN product_sets ps ON ps.id = be.product_set_id
 WHERE ps.owner_member_id = (SELECT owner_member_id FROM product_sets WHERE user_membership_id = <um> LIMIT 1)
 ORDER BY be.id DESC LIMIT 3;
SELECT status, source, amount FROM payment_requests WHERE user_membership_id = <um> ORDER BY id DESC LIMIT 3;
```

Expect a `recurring_payment` event **with a receipt number**, a `completed`
`source = 'billing_run'` transaction, `last_billed_at` stamped, `next_billing_date` advanced
one interval, and `failed_attempts = 0`.

**10. Assert the run guard.** Immediately re-run step 9. Expect
`200 { skipped_reason: 'already_completed_today', run_date, … }` with every counter zero —
**not** a 429, and not a second charge.

**11. A rejected recurring charge, and the pause.** Replace the stored token with one the
test account declines (or swap the card via the member's **Replace card** flow using a
declining test card), make the cycle due again, and run step 9 on **two different UTC
dates** (the day gate is `DATE(last_failed_at) = UTC_DATE()`; to simulate, set
`last_failed_at` back a day rather than waiting):

- run 1 → `failed: 1`, `paused: 0`, the event is `failed_billing` with one `failed` attempt
  carrying the provider's code, and `GET /user-memberships/:id` reports a derived
  `failed_attempts = 1`;
- run 2 (next UTC day) → `failed: 1`, `paused: 1`, `status = 'paused'`, plus a
  `status_change` audit row with `source = 'system'`;
- run 3 → the assignment is no longer selected at all.

**12. Settle it by hand.** On the failed event, Payments → Billing Events → **Retry Payment**
(after restoring a good token) or **Manual payment**. Expect a new `payment_requests` row on
the **same** `billing_event_id` with an incremented `attempt`, **no** new Billing Event, the
event's derived status flipping to `paid`, `failed_attempts` back to 0, and
`next_billing_date` advanced. The assignment stays `paused` — reactivate it explicitly via
its Assigned Plan.

**12a. The Billing Event actions (#1459).** The row's `⋮` offers, only where the API's flags
say so: **Pay Cash**, **Pay Card (external terminal)**, **Retry Payment** and **Waive**; there is
no Cancel. Pay Cash / Pay Card open a modal with the member, the full amount and the method —
closing it records nothing. **Accept** adds one completed attempt with `method` `cash` or
`card_terminal` (no provider call; Gymdesk cannot verify the terminal, staff do) on the same
event. A membership's *first* payment (Pending Payment) settles through
`POST /user-memberships/:id/record-payment` with the same `method`, which also activates it.
**Waive** needs a reason and writes a `waive` attempt of 0.00 on the same event, which becomes
`waived_billing`: no receipt, no money received, and it can no longer be paid or retried (409).
Submitting a settlement twice (or concurrently) leaves exactly one completed attempt.

**12a-bis. Change payment method (#4896).** The `⋮` of a **Scheduled** event offers **Change payment
method** (`can_change_payment_method`). Its modal reads `GET /payments/billing-events/:id/payment-method`
(the event, its current method, the methods it may be moved to) and **Accept** sends `PUT` with
`{ payment_method }`: `automated`, `members_app`, `cash` or `card`. Only `billing_events.payment_method`
changes; the billing run and Pay now read it. `409 billing_event_not_scheduled`
once the event left `scheduled`, `409 payment_method_unavailable` for an inactive method or Automated with
no stored card. Decisions taken: Automated needs the payer's stored card, as in Pay now; an edit of
the plan carries the choice to the new event of the same date.

**12a-ter. Change of the Default Payment Method (#4897).** `PUT /members/:id/default-payment-method`,
after the Profile's confirmation, also writes the new method on the Billing Events the member pays that
are `scheduled`, `failed`, `overdue` or `pending` and dated today (UTC) or later, in one transaction with
the audit entries of the member and of each event; it answers `billing_events_updated`. Nothing is
charged and no payment request changes. Decisions taken: the **payer's** default is the one that counts,
so a Family Owner's change reaches the events they pay and a child's reaches none of them; a `pending`
event's attempt goes on as it is, and the method decides the next one if it fails; the change overrides a
method chosen for one event (#4896); Automated stays saveable with no stored card (#3497), and the
confirmation warns about it; an earlier unpaid event is not written, so it keeps the method it has.

**12a-quater. The method of a new event (#4904).** Every Billing Event is written with
`payment_method` = its payer's Default Payment Method at that moment (`methodForNewEvent()`), and the
billing run collects it with that value only. Decisions taken: the **payer's** default counts, as in
#4897; no stored preference is written as `automated`; an unknown stored value is written as NULL. A due
event with no method is marked **Failed** with nothing attempted, as one with no stored card is (#3597),
and is skipped afterwards; an Overdue one stays Overdue. Migration 619 fills the events that were
`scheduled` (past-due ones included) and only those: an event that was already failed, overdue or
pending keeps NULL, so the run does not retry it and staff collect it (Retry Payment, Pay now).

**12b. Pay now (#3442).** The `⋮` of a **Failed**, **Pending payment** or **Scheduled** event that
nothing has paid offers **Pay now** (`can_pay_now`). Its modal reads `GET
/payments/billing-events/:id/pay-now` (the active catalogue methods; Members App, Cash and Card
usable, the stored-card Monei charge stays **Retry Payment**) and writes nothing until **Pay**
sends `POST …/pay-now` `{ method }`. *Members App* (since #4168) **hands the event off** to the
member: `payNowHandOff()` writes one pending attempt on the **same** event with no provider call
(no provider order, reference or page token) and answers `outcome: 'handed_off'` — staff see no
link; a repeated hand-off reuses the open one. The member pays it from the Members App (12c) and
the webhook settles it; a scheduled obligation or failed charge paid this way leaves the
schedule (retyped `recurring_payment`). An ignored hand-off is expired by `POST /billing/cleanup`
after the 24-hour abandoned window (its `page_token_expires` is stamped at hand-off), and the
event reads what it read before. *Cash* / *Card* (and Automated) record their attempt with no
hand-off left open: an unopened link or an open hand-off is expired first, a
scheduled obligation leaves the schedule (the nightly run finds nothing to collect on its date),
and the initial event of a Pending Payment Product Set activates it in the same transaction, as
the webhook does. Refused under the event's row lock, with `chargeGuard()`, for a paid event
(`409 already_paid`), one whose provider charge is unresolved (`409 payment_unresolved`) and a
Pending payment event whose cart was cancelled or expired (`409 cart_cancelled` / `cart_expired`,
shown in the modal before any method). Never a new Billing Event.

**12c. Pay now → Members App, seen by the member (#3498 stage 2).** The request Pay now raises is
the Members App cart card's (`GET /me/event-payments`: an event not cancelled, carrying a
staff-raised request, not a Pending Payment Product Set's initial event, which the set's own card
already pays; only to its payer). The card shows the event's amount and persisted lines with
**Pay** and **Cancel**. Pay (`POST /me/event-payments/:id/pay`) goes through the same
`payNowMembersApp()`: the open link if still valid (consent stamped), else the staff hand-off
attempt turned into the hosted checkout in place (#4168: one attempt, consent stamped), else a new
member attempt (`source = 'customer'`) on the same event. Cancel (`…/cancel`) asks the provider first and closes
the open attempts as `expired` — the event is **not** cancelled and stays owed (a scheduled one
still reads Scheduled, a failed one Failed); a settled or in-flight payment refuses
(`409 payment_settled` / `payment_unresolved`). `GET /me/payment-requests` reports
`event_payment` so the fee prompt never offers to pay the plan's fee for that request. Check: Pay
now → Members App on a failed event; the member sees the card; Cancel leaves the event Failed with
Pay now offered again.

**13. Receipts.** `POST /payments/:id/receipt` on the settled event issues a number if the
run did not; calling it twice must return the **same** number. `GET /me/receipts/:id` serves
it to the member. A `waived_billing` event must be refused with a reason.

**14a. A pre-paid cycle (#946).** Give the Plan a Pre-paid Duration of 2 and a Paid Duration
of 3, assign it and pay the first request: it asks for twice the fee. Run the billing run on
the next cycle — it is one of the periods that charge paid for, so expect `waived: 1` and a
`waived_billing` event with `notes 'prepaid_plan'`.

**14. A waived cycle.** Give the Plan a Free Period (or a Promotion whose Membership Fee
Benefit covers the date), assign it, make the cycle due, and run step 9. Expect
`waived: 1`, a `waived_billing` event with `amount 0` and the period status in `notes`,
**no** `payment_requests` row, `next_billing_date` advanced, and `last_billed_at`
**untouched**.

**15. Cleanup, both deadlines (#789).** Raise **two** requests. Open the checkout page of
the second one only (`GET /payment-page/token/:token`, which clears its `page_token`), do not
pay either, back-date both past the ten-minute TTL, then:

```bash
curl -sS -X POST http://localhost:3000/billing/cleanup -H "X-Internal-Secret: $INTERNAL_JOBS_SECRET"
```

Expect `{ expired: 1, expired_unopened: 1, expired_abandoned: 0 }`: the untouched request is
`expired` with `page_token = NULL`, and the **opened** one is still `pending` — that is the
whole point, because a completed webhook must still be able to land on it. To see the second
deadline, back-date the opened row's `page_token_expires` by more than
`PAYMENT_REQUEST_ABANDONED_HOURS` (default 24) and run cleanup again:

```sql
UPDATE payment_requests SET page_token_expires = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 48 HOUR)
WHERE id = <the opened request>;
```

Expect `{ expired: 1, expired_unopened: 0, expired_abandoned: 1 }`.

**16. Tear down.** Drop the throwaway gym, or `npm run db:down` and start clean.

### Open gaps

The #778–#790 hardening range in full, so this page says what is **not** built rather than
implying it is. Nothing above describes an open row as working; the ✅ rows are here because
the range was asked for and because each one changed behaviour a reader may remember
differently.

| # | Gap |
|---|---|
| [#778](https://github.com/cordel-app/gymdesk/issues/778) | ✅ done — the workflow reports the run's outcome |
| [#779](https://github.com/cordel-app/gymdesk/issues/779) | ✅ done — sidebar badge + dashboard card for failed payments awaiting action (B7) |
| [#780](https://github.com/cordel-app/gymdesk/issues/780) | ✅ done — one completed run per UTC date |
| [#781](https://github.com/cordel-app/gymdesk/issues/781) | ✅ done — a second daily attempt |
| [#782](https://github.com/cordel-app/gymdesk/issues/782) | partly done — endpoint shipped; Grafana check/alert pending (go-to-production) |
| [#783](https://github.com/cordel-app/gymdesk/issues/783) | ✅ done — allowlist removed; per-route limiter; secret rotation pending (go-to-production) |
| [#784](https://github.com/cordel-app/gymdesk/issues/784) | partly done — workflows parametrised; production environment pending (go-to-production) |
| [#785](https://github.com/cordel-app/gymdesk/issues/785) | ✅ done — a rejection escalates to a pause |
| [#786](https://github.com/cordel-app/gymdesk/issues/786) | ✅ done — `draft`/`awaiting_payment` and `POST /:id/submit` retired; an assignment is `active` from creation |
| [#787](https://github.com/cordel-app/gymdesk/issues/787) | ✅ done — the run allocates receipt numbers |
| [#788](https://github.com/cordel-app/gymdesk/issues/788) | ✅ done — replacing a card charges nothing |
| [#789](https://github.com/cordel-app/gymdesk/issues/789) | ✅ done — cleanup keeps an opened request `pending`, so a member's payment is not lost |
| [#790](https://github.com/cordel-app/gymdesk/issues/790) | ✅ done — the first `next_billing_date` (and a reactivated one) is the first boundary after today; elapsed and paused cycles are written off |
| — | Partly closed by [#2087](https://github.com/cordel-app/gymdesk/issues/2087): a first payment is read back from the provider when the hosted page finishes and before cleanup writes an opened request off (§A4, §B8). There is still no job that compares settled rows, recurring (MIT) charges or refunds against the provider. |

Production-readiness items (live credentials, Monei AoC, the dedicated
`fitness-pay` VPS) are tracked in `docs/go-to-production.md` §5, not here.

## A 4-weekly Session Benefit on the gym's grid (#3687)

A Session Benefit renewing every 4 weeks is billed and renewed on the gym's 28-day grid (`FOUR_WEEK_GRID_EPOCH`), not on the Membership Plan's cadence. Decisions taken with the ticket:

- **The first allowance is prorated in sessions, and the charge follows the sessions.** The start date grants `ceil(quantity × days to the next grid date / 28)` sessions, and the line charges those sessions at the line's unit price and treatment (`allocateSessionUnits()`), so the quantity shown and the amount charged always agree. A member starting 18 days before a grid date with `1 | Every 4 weeks` at €45 −50% pays €22.50 for 1 session.
- **Only new contracts.** The rule applies to assignments starting on or after `SESSION_GRID_ALIGNMENT_FROM` (2026-12-01): an earlier contract was billed and granted on its start-date schedule, so its balance and paid allowance never move retroactively.
- **Only `four_weeks`.** Weekly, monthly and yearly allowances keep #918's summary onto the plan's billing dates.

## A renewing Session Benefit bills on the plan's schedule (#4132)

The engine already summarised a renewing Session Benefit onto billing dates (#918, #3687), but the Product Set planner filed every `session` line as an unscheduled one-off, so the rolling billing window did not bound it and Billing Window Maintenance persisted one event per projected renewal (38 in the reported case). Decisions taken with the ticket:

- **Which schedule is decided in one place.** `sessionLineScheduleKey()` (`api/src/domain/sessionAllowanceSchedule.ts`): `once` or no Frequency stays a one-off (no schedule); weekly, monthly and yearly allowances take the plan's schedule; a 4-week-grid allowance takes the plan's schedule when the plan bills every 4 weeks, else the owner's 4-week schedule on the grid, which `allocateItemSchedules()` opens for a new plan. A plan line stores no schedule (no migration): the planner finds the schedule from the line's Frequency.
- **The allowance is charged on the plan's billing dates.** `buildSessionAllowanceStream()` now joins the plan's schedule exactly as the Membership Fee does (`alignedFeeStretch()`): the renewals of the first stretch are charged on the start date, then each schedule date charges that period's renewals. Renewals are still counted from the start date, so no session is lost or counted twice; only their grouping onto dates follows the schedule.
- **Nothing is rewritten.** Unscheduled session events already persisted stay as they are and are still charged once (a later period whose plan event already exists is reported as covered, never appended to); they leave with the next replacing version (`replaceFutureScheduledEvents()`). A Product Set whose 4-week grid schedule does not exist yet keeps the pre-#4132 one-off filing until its next version allocates one.

## A Promotion grant never raises a plan line's price (#4200 stage 3)

Where a plan line and an applied Promotion grant price the same Product, the engine charges the lower of the two: a covering grant whose treatment would put the period (`resolveCoveredCharge()`) or the units it covers (`allocateSessionUnits()`) above the plan's own treatment of them is not applied, the plan's treatment stands and the Promotion explains nothing on that line. A grant that lowers the price is applied exactly as before, so every configuration where the Promotion is the better offer bills to the cent as it did. Decisions taken: the comparison is per period (recurring) and per covered unit block (one-off / session), never per contract; a grant that leaves the price equal still applies as before. A Promotion's required Products the plan does not include are added as Optional lines only on the member's confirmation in the Members App, as staff confirm them in the Admin (#3651).
