# Gymdesk Roadmap

What the product does today, what is still open, and the decisions that shape the next work. Every ticket is a GitHub issue in `cordel-app/gymdesk`; the issue body holds the scope and the acceptance criteria, this file is the map.

The record of how each ticket landed is `docs/changelog.md` — one entry per shipped ticket, by month. Nothing in this file is a diary: the Status table below is rewritten by area when an area's open item closes, never appended to.

## Status (2026-12-16)

**`pro` is live.** The first real gym (EFORGE) has run on `pro` since 2026-12-12. Since then only critical fixes go to `pro`; everything else ships to `dev` and waits for the next agreed `pro` deploy. GitHub shows **11 open issues**: 5 are `pro` launch steps done by hand, 3 are the mobile epic, 3 are product tickets opened on 2026-12-15.

| Area | State | Since October (see `docs/changelog.md`) | Open |
|---|---|---|---|
| Platform: gyms, centers, staff, roles, flags, audit, Clerk, deploy | Live on `pro` | Multiple profiles per staff member, gym Maintenance status, Terms & Conditions URL, Default Language, tab-level feature flags, system jobs with Debug/Sandbox runs, Cordel Export/Import, Member mode for superadmins, member self-deletion | `pro` hardening (#3898, #3901; Launch blockers in `docs/go-to-production.md`) |
| Membership Plans, assignments & Product Sets | Live | `user_memberships` replaced by plan snapshots (#2125 finished), several plans per member with Add/Replace, carts and purchases, families and payers, pending cancellation and reactivation, per-member fee scope, Direct Adjustments | #4435 (live Final Price, PR #4457) |
| Billing, payments & fiscal documents | Live (real money not yet verified on `pro`) | Persisted Billing Event status, Pay now, refunds and Refund Receipts, saved-card payments, cancel in every state, VERI*FACTU (records, AEAT submission, Anulación, F3 replacement), invoices per line tax, Payment Provider commission settings (stored only) | #3902 (live Monei check), #4453 (Payments Dashboard KPIs), #4454 (Payment Providers theme) |
| Products & Promotions | Live | Merchandise delivery, One per Member / One-time purchase, Online products, Mandatory Products register, Apply by default, Public/Staff Only Promotions | — |
| Calendar, bookings & Professional Services | Live | Family wallets, reservations, Pre-booked status, recurring slots with schedule rules, Buffer Time, holidays in schedules, Online events | — |
| Members (admin) | Live | Families and Viewer role, Access Rights lock-out, account links for existing Clerk accounts, Default Payment Method, First / Last Name synced with Clerk (#4451) | — |
| Members App (web) | Live | Cart and checkout, Purchases and Payments tabs, Add Plan overview, past plans, device-clock event times, gym feature toggles | — (#4452 shipped; its Clerk template and device checks are `docs/go-to-production.md` items) |
| Mobile app | Android on Google Play (build 52); iOS approval pending | Sign in with Apple, Xcode 27 builds, account deletion in-app | #1077, #1075, #1078 |
| Nutrition & Goals | Live | Base Meals, template imports, immutable active plans with versions | — |
| Training & exercises | Live | Template imports with cascading Exercises, MOV/WebM video upload, standalone exercises, staff Progress tab | — |
| Docs & process | — | Hard constraints moved to `docs/constraints/` (2026-12-15) | — |

## Open work (2026-12-15)

Every open issue, with what is left. An issue appears once.

**`pro` launch (manual owner steps, not for the routines)**
- [#3897](https://github.com/cordel-app/gymdesk/issues/3897) Clerk Production instance. The mobile profile and `MOBILE_ALLOW_NAVIGATION` already name the Production hosts (#4383), and the dev application is described as retired there. Left: confirm `pro`'s keys are `pk_live_…` / `sk_live_…`, then close.
- [#3898](https://github.com/cordel-app/gymdesk/issues/3898) Variables still missing in the `pro` environment: `TZ`, the five `VERIFACTU_SOFTWARE_*`, `COMPLIANCE_CREDENTIALS_ENCRYPTION_KEY`, the four relay hop counts. Checked 2026-12-15: none of them is set.
- [#3899](https://github.com/cordel-app/gymdesk/issues/3899) First deployment. Left: confirm `pro` API logs reach Grafana Cloud Loki.
- [#3901](https://github.com/cordel-app/gymdesk/issues/3901) Scheduled jobs against `pro`. Left: one manual dispatch of each, and the Grafana contact point.
- [#3902](https://github.com/cordel-app/gymdesk/issues/3902) A real payment end to end on the live Monei account.

**Product**
- [#4435](https://github.com/cordel-app/gymdesk/issues/4435) Live Final Price while editing a manual adjustment. PR #4457 open.
- [#4453](https://github.com/cordel-app/gymdesk/issues/4453) Payments Dashboard money KPIs, drill-down, member debt ranking.
- [#4454](https://github.com/cordel-app/gymdesk/issues/4454) Cordel → Payment Providers follows the theme.
- [#4471](https://github.com/cordel-app/gymdesk/issues/4471) Remove the primary-assignment `projects_assignment` flag (staged plan on the issue). Stages 1 (drop the flag, resolve a set's assignments by identity), 2 (every plan of a cart is an ordinary assignment), 3 (Draft and Active-set editing per assignment), 4 (billing per assignment), 5 (cancellation and retire lookups per assignment), 6 (the Billing Event's scalar assignment) 7 ("no plan" and the stale plan Draft read over every plan of a set), 8 (the `⋮ → Edit` adoption path read over every plan) and 9 (whether a cart awaits staff setup, read over every plan) and 10 (the own-chain conflict check over every plan of the Active set) and 11 (each plan read as its own assignment: beneficiaries, snapshot sync, *My Plans*, the bridge's first-plan check) merged; stage 12 (the Promotion's edited assignment read off the targeted plan, the projection's predecessor read off the first plan's snapshot) PR open; left: stage 13 (the version-level lines reader, the Member card's scalar `user_membership_id` and `ends_at`, retiring `productSetLegacyAssignmentIdSql()` / `productSetPrimaryAssignmentSql()`, closing doc rewrite).
- [#4483](https://github.com/cordel-app/gymdesk/issues/4483) Safe Remove member with plan and recurring Product reassignment. Stage 1 (the removal preview and the shared-plan / shared-Product block) merged; left: stage 2, the Product Set and billing reorganization that moves the member's individual plans and recurring Products into a new family and Active set of their own, and stage 3, the Admin's modals.

**Mobile app**
- [#1077](https://github.com/cordel-app/gymdesk/issues/1077) WP5 release: Android is on Google Play. App Review refused iOS 1.0.0 (build 52) over the Sign in with Apple button; the fix is merged (#4313) and the iOS approval is pending.
- [#1075](https://github.com/cordel-app/gymdesk/issues/1075) Sign in with Apple: shipped as Clerk's own button (#4313); closes with the iOS approval.
- [#1078](https://github.com/cordel-app/gymdesk/issues/1078) The epic; closes with WP5.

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

Everything since September 2026 ran as individual issues rather than phases; `docs/changelog.md` lists them and the Status table above says where each area stands.

## Mobile app (Capacitor shell)

**Status (2026-12-15): Android on Google Play (production track, build 52); iOS approval pending after App Review refused build 52 (fixed in #4313).** Epic: [#1078](https://github.com/cordel-app/gymdesk/issues/1078). Stage 1 is one generic app ("Cordel Fitness"); per-gym apps are a later stage on request. Plan and design rules: `docs/mobile-app.md`; operation: `docs/mobile-runbook.md`; decision: `docs/decisions.md` #18. WP1–WP4 (#1072, #1073, #1074, #1076) are done; WP3b (#1075, Sign in with Apple) and WP5 (#1077, release) close with the iOS approval.

## Critical path (2026-12-15)

- **Make `pro` safe to change** before the next non-critical deploy: the Launch blockers in `docs/go-to-production.md` (missing variables, environment protection, a database backup before migrations, a `pro` deploy only from a green commit, the live payment check).
- **iOS approval** closes the mobile epic.
- **Product tickets** (#4435, #4453, #4454) are independent of each other.
