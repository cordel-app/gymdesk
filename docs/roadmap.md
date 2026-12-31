# Gymdesk Roadmap

What the product does today, what is still open, and the decisions that shape the next work. Every ticket is a GitHub issue in `cordel-app/gymdesk`; the issue body holds the scope and the acceptance criteria, this file is the map.

The record of how each ticket landed is its pull request; `docs/changelog.md` is the archive of the tickets shipped until 2026-12-25. Nothing in this file is a diary: the Status table below is rewritten by area when an area's open item closes, never appended to.

## Status (2026-12-31)

**`pro` is live.** The first real gym (EFORGE) has run on `pro` since 2026-12-12. Since then only critical fixes go to `pro`; everything else ships to `dev` and waits for the next agreed `pro` deploy. *Open work* below lists **6 open issues**: 2 are `pro` launch steps done by hand, 3 are EFORGE's own mobile app, 1 is the removal of the main plan of a Product Set. The mobile app is live on both stores.

| Area | State | Since October | Open |
|---|---|---|---|
| Platform: gyms, centers, staff, roles, flags, audit, Clerk, deploy | Live on `pro` | Multiple profiles per staff member, gym Maintenance status, Terms & Conditions URL, Default Language, tab-level feature flags, system jobs with Debug/Sandbox runs, Cordel Export/Import, Member mode for superadmins, member self-deletion | `pro` hardening (#3898; Launch blockers in `docs/go-to-production.md`) |
| Membership Plans, assignments & Product Sets | Live | `user_memberships` replaced by plan snapshots (#2125 finished), several plans per member with Add/Replace, carts and purchases, families and payers, pending cancellation and reactivation, per-member fee scope, Direct Adjustments with a live Final Price (#4435) | #4881 (no main plan in a Product Set) |
| Billing, payments & fiscal documents | Live (real money not yet verified on `pro`) | Persisted Billing Event status, Pay now, refunds and Refund Receipts, saved-card payments, cancel in every state, VERI*FACTU (records, AEAT submission, Anulación, F3 replacement), invoices per line tax, Payment Provider commission settings (stored only), Payments Dashboard money KPIs and member debt ranking (#4453), Income → Invoices, Suppliers with encrypted bank accounts and a key per gym (#4828; flag off, needs the secret `FINANCIAL_DATA_ENCRYPTION_KEY`), Expenses with payments, documents and Recurring Expenses (#4833; flags off) | #3902 (live Monei check) |
| Products & Promotions | Live | Merchandise delivery, One per Member / One-time purchase, Online products, Mandatory Products register, Apply by default, Public/Staff Only Promotions | — |
| Calendar, bookings & Professional Services | Live | Family wallets, reservations, Pre-booked status, recurring slots with schedule rules, Buffer Time, holidays in schedules, Online events, Sharing Type on the Professional Service (#4493), staff book a Professional Services event the Members App's way with one Save (#4542) | — |
| Members (admin) | Live | Families and Viewer role, Access Rights lock-out, account links for existing Clerk accounts, Default Payment Method, First / Last Name synced with Clerk (#4451), payer attribution across Owner changes and Viewer financial access (#4645) | — |
| Members App (web) | Live | Cart and checkout, Purchases and Payments tabs, Add Plan overview, past plans, device-clock event times, gym feature toggles | — (#4452 shipped; its Clerk template and device checks are `docs/go-to-production.md` items) |
| Mobile app | Live on the App Store (iOS 1.0.0, build 58, Spain) and Google Play (production track) | Sign in with Apple, Xcode 27 builds, account deletion in-app | EFORGE's own app (#4628, #4630, #4631) |
| Nutrition & Goals | Live | Base Meals, template imports, immutable active plans with versions | — |
| Training & exercises | Live | Template imports with cascading Exercises, MOV/WebM video upload, standalone exercises, staff Progress tab | — |
| Docs & process | — | Hard constraints moved to `docs/constraints/` (2026-12-15) | — |

## Open work (2026-12-31)

Every open issue, with what is left. An issue appears once.

**`pro` launch (manual owner steps, not for the routines)**
- [#3898](https://github.com/cordel-app/gymdesk/issues/3898) Variables still missing in the `pro` environment: `TZ`, the five `VERIFACTU_SOFTWARE_*`, `COMPLIANCE_CREDENTIALS_ENCRYPTION_KEY`, the four relay hop counts. Checked 2026-12-27: none of them is set, and the unused `DATABASE_URL_MIGRATIONS` secret is still to be removed.
- [#3902](https://github.com/cordel-app/gymdesk/issues/3902) A real payment end to end on the live Monei account. A card registration and its webhook worked on 2026-12-24; no charge, receipt or refund has been verified.

**Product**
- [#4881](https://github.com/cordel-app/gymdesk/issues/4881) No main plan in a Product Set. Stages 1 to 3 done: activation resolves every plan on its own, every write of a plan names its plan (snapshot sync, Draft writers, Promotions, reprice), and every reader lists all the plans (Member card, `/me`, forecast, first charge, consistency report). Left (stage 4): `product_sets.membership_plan_id`, the set-level dates, and the engine's label of the first plan (the set's id, which stored Initial Payment waivers are keyed by).
- [#4628](https://github.com/cordel-app/gymdesk/issues/4628) EFORGE's own mobile app, the epic of the two below. What is left is under *Mobile app* further down.
- [#4631](https://github.com/cordel-app/gymdesk/issues/4631) App profile, Google and Firebase clients, CI environment.
- [#4630](https://github.com/cordel-app/gymdesk/issues/4630) Store accounts, brand material and publication.

## Decisions

- **Database (updated 2026-07-03)**: migrate from Neon PostgreSQL to **Oracle HeatWave MySQL**
  (paid tier, ~€50/mo) for predictable pricing and single-vendor infra. Tracked as
  **Phase M ([#45](https://github.com/cordel-app/gymdesk/issues/45)–[#49](https://github.com/cordel-app/gymdesk/issues/49))**, which **blocks Phase 1**. MySQL consequences for later tickets:
  partial unique indexes (P1.5, P2.5) become generated column + unique index; `jsonb`/`inet`
  (P6.1) become `JSON`/`VARCHAR(45)`; `RETURNING` is replaced by insert + select helpers.
- **Multi-location (updated 2026-07-15)**: shipped as **Phase 9 — Centers (#59)**, superseding
  the deferred Phase 7 `gym_locations` design (never built). `Center` is the single location
  concept; `Gym` remains the tenant boundary.
- **Payments**: internal `billing_events` ledger first (staff-recorded); MONEI is the active PSP for Phase 8 (replaced Stripe/Paycomet). Gymdesk owns all subscription logic; MONEI only tokenizes and charges. PCI scope minimized via isolated `fitness-pay` container at `pay.vdicube.com`.
- `fares` → `membership_plans` and `subscriptions` → `user_memberships` **evolve in place**
  with data-carrying migrations; old routes/pages are replaced.
- Trainers are existing `coach`-role rows in `gym_memberships`; trainer data (specialities)
  attaches there.
- Lookup vocabularies (`benefit_types`, `charge_types`, `action_types`) are global tables
  (no `gym_id`), seeded in their migrations. Statuses are `text` + CHECK constraints.
- Exercises/muscles catalog is **per-gym**, with an idempotent `import-defaults` seed endpoint.
- "Replaces" tickets keep the old route mounted until the phase's frontend ticket lands,
  then delete it.

## Conventions

Every feature ticket follows `docs/feature-patterns.md`: migration → Express router
(`requireRole` guards, `gym_id` filter, `ER_DUP_ENTRY`→409) → register in `api/src/index.ts` →
admin page (Members page as staff-level/soft-delete template, Plans page as admin-only
template) → Sidebar → i18n (en/es/ca).


## Shipped phases

The original phase plan, derived from the target ER model, is complete. One line per phase; the per-ticket detail is in `docs/changelog.md` under the month named.

| Phase | Tickets | Closed | Notes |
|---|---|---|---|
| M — MySQL migration | #45–#49 | 2026-07-04 | Neon PostgreSQL → Oracle HeatWave MySQL; Knex migrations, mysql2 data layer, cutover deploy |
| 0 — Foundation | #2–#4 | 2026-07-04 | Shared DataTable, CrudModal, ConfirmDialog, StatusBadge; member app shell |
| 0a — Structured logging | #177 | 2026-07-22 | pino in the API |
| 0b — Log shipping | #178 | 2026-07-22 | Grafana Alloy → Grafana Cloud Loki; config kept in `infra/alloy/`; its deploy workflow was removed and Alloy is being taken off the VPSs |
| 1 — Membership plans & billing core | #5–#12 | 2026-07-12 | `fares` → `membership_plans`, `subscriptions` → `user_memberships`, `billing_events` ledger, member app My Membership |
| 2 — Classes v2 | #13, #15–#20 | 2026-07-12 | Rooms, class types, `class_sessions`, bookings with waitlist and attendance, member app schedule (#14 Specialities removed in #219) |
| 3 — Class packages | #21–#24 | 2026-07-12 | Package catalogue, credits, consume/refund on the booking lifecycle |
| 4 — Promotions | #25–#29 | 2026-07-12 | Promotions, plan targeting, apply to memberships, member app surfaces |
| 5 — Workouts & training | #30–#35 | 2026-07-12 | Exercises and muscles, workout builder, training plan templates, assignments, logs, member app Training tab |
| 6 — Audit log | #36–#38 | 2026-07-12 | `audit_logs`, `recordAudit`, instrumented routes, backoffice viewer |
| 9 — Centers | #59 | 2026-07-16 | `Center` as the single location concept; supersedes the never-built Phase 7 (`gym_locations`, #39–#41, closed) |
| Member app follow-ups | #105–#107 | 2026-07-19 | Home dashboard, class packages, profile — the gaps found by spike #85 |
| 8 — MONEI payments | #179–#185, #204, #205, #306 | 2026-08-17 → 2026-09-03 | Provider abstraction, payment requests and webhooks, the isolated `fitness-pay` page, recurring MIT run, cash payments and receipts, IP allowlist. Process documentation: `docs/payments.md` (#791). Old Stripe tickets #42–#44 superseded. |

Everything since September 2026 ran as individual issues rather than phases; `docs/changelog.md` lists them until 2026-12-25, later ones are in their pull requests, and the Status table above says where each area stands.

## Mobile app (Capacitor shell)

**Status (2026-12-18): live on the App Store (iOS 1.0.0, build 58, Spain, since 2026-12-14) and on Google Play (production track); stage 1 is done.** Epic: [#1078](https://github.com/cordel-app/gymdesk/issues/1078). Stage 1 is one generic app ("Cordel Fitness"); per-gym apps are a later stage on request. Plan and design rules: `docs/mobile-app.md`; operation: `docs/mobile-runbook.md`; decision: `docs/decisions.md` #18. Every work package is closed: WP1–WP4 (#1072, #1073, #1074, #1076), WP3b (#1075, Sign in with Apple) and WP5 (#1077, release).

**Stage 2, EFORGE's own app** (epic [#4628](https://github.com/cordel-app/gymdesk/issues/4628)): the API and Members App halves (#4629, #4636) and the app profile with its CI (#4631 stage 1) are merged, so a test APK can be built. The gym's mapping on `pro` and the Android Google and Firebase registrations are done. Left on #4631: trying sign-in and push on an Android phone, the iPhone registrations and `MOBILE_APP_ASSOCIATIONS`. #4630: the store listings, the reviewer member, a first set of screenshots and the Play feature graphic are ready and approved (`apps/mobile/store/eforge/listing.md`); EFORGE's Apple and Google Play accounts wait on the gym's company data and signed authorization.

## Critical path (2026-12-25)

- **Make `pro` safe to change** before the next non-critical deploy: the Launch blockers in `docs/go-to-production.md` (missing variables, environment protection, a database backup before migrations, a `pro` deploy only from a green commit, the live payment check).
- **EFORGE's own app** (#4628) waits on the gym's company data and signed authorization for its store accounts.
