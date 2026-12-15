# Gymdesk

Multi-tenant Gym Management SaaS. Express backend + Next.js frontend + MySQL 8 (Oracle HeatWave) + Clerk auth.

## Before implementing any feature

For any issue that involves new API surface, DB schema changes, or significant UI work, write a plan first and get approval before coding. A plan should cover: migrations, API endpoints, frontend sections, tests, and doc updates. Keep it concise — bullet points per layer, not prose. The three routines (`gymdesk-issues`, `gymdesk-features`, `gymdesk-tasks`) do not wait for that approval: a question with a reasonable default is answered with the default and recorded under "Decisions taken" in the PR, and only a question with no default (marked **Blocking question**) parks an issue.

**Issue type `Task` is the marker for work that needs no plan.** A GitHub issue whose type is set to **Task** is a small, self-contained fix or change that needs no new API surface, no migration and no significant UI, so the plan-first rule above does not apply to it. Whoever writes the issue (Oscar, usually) sets the type by hand; that is the whole opt-in. Tasks are consumed only by the `gymdesk-tasks` routine (`skills/routines/gymdesk-tasks.md`); issues of type **Feature** are consumed only by `gymdesk-features` (`skills/routines/gymdesk-features.md`); every other issue (untyped, or any other type such as Bug) is the `gymdesk-issues` routine's, which searches with `-type:Task -type:Feature`. If a Task turns out to need any of those after all, it is not implemented: comment and retype it as a normal issue. Do not mark such work with a label or a `fix:` title prefix — the type is the one signal both routines filter on.

Read these files first — they contain the full context needed to implement correctly:

- `docs/architecture.md` — starts with a TL;DR; full codebase structure, auth, roles, DB conventions below it
- `docs/feature-patterns.md` — step-by-step checklist and code templates for new features
- `docs/roadmap.md` — what each area of the product does today, the open issues and what is left on each, the settled decisions and the shipped phases. Short, by design: it is rewritten, never appended to
- `docs/changelog.md` — one entry per shipped ticket, by month; the record of how the product got here. The only doc a ticket appends to
- `docs/constraints/` — the hard constraints, one file per area (indexed under *Hard constraints* below). Read the file for the area you change
- `docs/rules.md` — the business rules stated for a person: one plain entry per rule with its ticket and the module that enforces it. A view of the hard constraints, kept in step by the Finishing-a-task checklist; read it to learn what the product does, read the constraint to implement against it
- `docs/decisions.md` — settled architectural choices (MySQL, Clerk, no ORM, etc.) — don't re-litigate these
- `docs/payments.md` — **required reading for anything that touches money**: the first-payment (CIT) and recurring-charge (MIT) processes end to end, the data model with its CHECK sets, the provider boundary, and the manual test runbook. `docs/constraints/billing-and-payments.md` holds the rules; that document is how the two processes actually run.
- `docs/mobile-app.md` — **required reading for anything that touches the iOS/Android app** (Capacitor shell, native sign-in, push tokens, universal links): the plan, what the 2026-10-04 spike proved, and the design rules that keep per-gym apps (stage 2) a configuration of the generic app (stage 1) rather than a fork.

Use **Members** as the reference implementation for staff-level CRUD with soft-delete.
Use **Plans** (`api/src/api/membership-plans.ts` + `apps/admin/src/app/[locale]/plans/`) as the reference implementation for an admin-only CRUD API and its Inline row CRUD frontend (expandable rows, no modals — see `docs/feature-patterns.md`). For the Modal CRUD frontend shape, see Class Types.

Use `/plan` to generate a structured implementation plan before coding. Use the `db-reviewer` agent to check migration files. Use the `test-writer` agent to generate test files.

## Parallel agents (worktree workflow)

Multiple Claude Code agents may work simultaneously, each in its own worktree and feature branch.

### Ground rules

- **One agent per worktree.** Never modify files in another agent's worktree directory.
- **One feature branch per task.** Always branch from `main`; never branch from another feature branch.
- **No destructive Git commands** (`git reset --hard`, `git clean -fd`, `git checkout -- .`, `git restore .`, `git branch -D`) unless the user explicitly requests them. Never discard changes to make a merge succeed.

### Required sync before feature completion

Before a feature is considered complete, the agent must integrate the latest `origin/main` into its branch:

```bash
git fetch origin
git merge origin/main   # always merge, never rebase
```

If conflicts occur:
- Resolve them carefully — preserve valid changes from **both** sides.
- Never blindly choose "ours" or "theirs".
- Pay particular attention to `docs/changelog.md` and `docs/roadmap.md` (see below).
- Run tests after resolving conflicts.
- Confirm the working tree is clean before marking the feature done.

Use `/finish-feature` to run through the full sync + test + status checklist automatically.

### Special handling of docs/changelog.md and docs/roadmap.md

Both are shared files modified by multiple parallel agents, and they answer two different questions (split on 2026-10-09, after the application-status review found the roadmap's Status section a month stale).

`docs/changelog.md` is the **record**: one `- **Done**: #N (…)` entry per shipped ticket (one per stage for a staged ticket), under the month heading of the day it merges, newest month first. A ticket appends its entry once and never edits it afterwards; an entry is never written as *In progress* — the PR that merges the work is the one that adds it, so by the time it exists the work is done.

- Add your entry at the **top** of the current month's section; create the month heading if it is the first entry of the month.
- Do not reformat, reorder or remove another agent's entries.
- When resolving merge conflicts, keep both sides' entries — merge the section manually rather than picking one side.
- Always sync with `origin/main` before the final commit if it was modified.

`docs/roadmap.md` is the **state**: a Status table with one row per area and an *Open work* list naming every open issue with what has merged and what is left. It is rewritten in place, never appended to, and a ticket touches it only when it changes the state of an area: closing an open issue removes that issue's bullet and updates the row (and the open-issue count in the header); opening a new stage of an open issue updates the bullet; a ticket that closes nothing open leaves the file alone. Do not add a per-ticket paragraph to it — that is the changelog's — and do not leave an item reading *in progress* after its issue closes.

## Hard constraints

The hard constraints are binding rules that code must not break. They live in `docs/constraints/`, one file per area. **Before changing code in an area, read that area's file** (grep it for the table, module or route you are touching). `docs/rules.md` states the same rules for a person.

| File | Covers |
|---|---|
| `docs/constraints/platform.md` | Tenancy, auth and roles, permission matrix and feature flags, rate limits, system jobs and run guards, DB pool and SQL rules, audit, Clerk accounts and invitations, gyms (legal identity, maintenance, terms), locale and time settings, CI runners, Cordel export/import |
| `docs/constraints/plans-and-products.md` | Membership Plans, plan snapshots and assignments, Product Sets and their versions, Products, Promotions, carts and purchases, families and payers |
| `docs/constraints/billing-and-payments.md` | Billing engine and simulations, Billing Events and their status, the nightly run and dunning, payment provider boundary, settlement, refunds, receipts, invoices, VERI*FACTU |
| `docs/constraints/calendar-and-services.md` | Activities and occurrences, bookings, waitlist, cancellation window, notifications and reminders, Professional Services, wallets and reservations, recurring slots |
| `docs/constraints/members-app-and-mobile.md` | Members App chrome and theme settings, native modules, push, the Capacitor shell, universal links, mobile builds |
| `docs/constraints/admin-ui-and-themes.md` | Admin list/card/form chrome, read-only expanded rows and `⋮ → Edit`, tabs, navigation, Home dashboard, Calendar UI, themes |
| `docs/constraints/media-and-storage.md` | R2 storage, the server-side image pipeline, object keys and sweeps, theme assets |
| `docs/constraints/training-nutrition-goals.md` | Exercises and their catalogue, Training and Workout templates, Assigned Training Plans and progress, Nutrition Library and plans, Personal and Nutrition Goals |

### Cross-cutting rules (apply everywhere)

- No microservices, no event sourcing, no AI/LLM integrations. One database: MySQL 8 (HeatWave when deployed).
- Every domain table has `gym_id` and every query filters by it. A shared platform catalogue (`gym_id IS NULL` = System row) is read with `(gym_id IS NULL OR gym_id = ?)` and every write checks the row's own `gym_id`. Details: `platform.md`.
- All config via environment variables, no hardcoded values. A runtime value reaches a deployed app only through its deploy workflow (`deploy*.yml`); never edit a unit on a VPS.
- No query binds `LIMIT ?`; validate the integer and write it into the statement.
- Every pooled MySQL connection runs on UTC (`establishUtcSession()`); never open a second pool.
- An amount crosses the payment provider boundary in minor units (`toMinorUnits()`); everything on our side is euros.
- A payment is settled only from the provider's own answer, through `settlePaymentRequest()`.
- A new value of a CHECK-constrained column (notification type, event type, status, …) goes in its declaration **and** its CHECK in the same change.
- A new `recordAudit({ entityType })` needs an `AUDIT_ENTITY_REGISTRY` entry.
- Translated UI labels live in `apps/*/locales/base/{en,es,ca}.json`; translated data lives in a `(entity_id, locale)` junction resolved server-side. next-intl's `t()` has no `defaultValue`: decide a fallback before calling it.
- Every date, time and amount in either app goes through the gym formatter (`gymFormat.ts`).
- No self-hosted runner in a workflow a pull request can trigger.
- A CodeQL alert is never suppressed with a comment.
- Business logic lives in the API; the frontends do not duplicate it. Define the API contract before building UI.
- The entity is a **Product** and the person is a **Member** (`Miembro` / `Membre`); the retired terms are gated by tests.

### Writing a constraint

A new rule goes in its area file as one bullet, stated as the **current** rule: what is true, the module that enforces it, the ticket, and what not to do. When a rule changes, rewrite its bullet instead of appending "since #N …" history; the history belongs in `docs/changelog.md`. Keep `CLAUDE.md` for cross-cutting rules only.

- The **Member entity is called a Member on screen, in every language** (#1026): `Member`/`Members` in English, **`Miembro`/`Miembros`** in Spanish, **`Membre`/`Membres`** in Catalan. `Socio`/`Socios` and `Soci`/`Socis` are retired as user-facing terms — new copy never reaches for them, and `api/src/test/member-terminology.unit.test.ts` fails the build if either appears in a locale **value** of either app or in the privacy policy's own prose (in the API suite, because CI runs `npm test` in `api/` only). It is a copy rule and nothing else: the locale **keys** are English identifiers, and `members`, `Member`, `MEMBERS`, the `member` role, `/members`, `member-centers` and every other technical identifier are the domain's own names and stay as they are — renaming one to match a label is the thing the ticket forbids. Two things are deliberately not drift. The compound name of another entity keeps that entity's wording rather than the Member's: the **Membership Fee** is `cuota de membresía` / `quota de membresia` and the **Membership Plan** is `plan de membresía` / `pla de membresia`, which is what these files already said everywhere else, so removing the retired word renamed no second entity. And `api/src/lib/receipt-pdf.ts`'s `'Socio'` is the placeholder printed where a person's *name* goes on a Spanish fiscal receipt, not a label of this domain, so it is out of the gate and out of the rule. Do not reintroduce the retired words, translate the entity a fourth way, or add a second place that decides its name.
- **Training Plan Templates** and **Assigned Training Plans** are two different things, and the UI says which (#970): the reusable, gym-wide definitions are *Training Plan Templates* (`/{locale}/training-plan-templates`, and Cordel's *Base Training Plan Templates*, whose nav label names the templates its page is headed after), while the plans a member holds are *Assigned Training Plans* — the sidebar item, the `/{locale}/training-plans` heading, the Member card's section and their empty states. It is a wording rule and nothing else: the locale **keys** (`nav.training_plans`, `training_plans.title`, `members.section_training_plans`, `member_training_plans.title`), the routes, the `training.training_plans` feature key and every API field stay as they are, so do not rename an identifier to match a label; singular entity strings (`+ New Training Plan`, *From a Training Plan Template*) name one plan rather than the section and keep their wording; and the Members App's own page stays *My Training Plan*, which already says whose plan it is.
- Backend-first: define the API contract before building UI.
- Do not duplicate business logic in the frontend.

## Local development

```bash
npm run db:up          # start MySQL 8 (docker compose)
npm run db:migrate     # run pending migrations
npm run dev:api        # Express on :3000
npm run dev:admin      # Next.js admin on :8081
npm run dev:member     # Next.js member app on :8082
```

Copy `.env.example` to `.env` in each app directory before starting.

## API tests

Run tests with `npm test` inside `api/`. All test files live under `api/src/test/`. Reuse the helpers in `helpers.ts` — `createTestGym`, `createTestMembership`, `request`, etc.

### Testing policy: behaviour first, integration tests as the default

The goal is maximum confidence in the system's real behaviour at minimum creation and maintenance cost — not more tests and not coverage. AI-generated tests are the main risk: they tend to restate the implementation's own (mis)reading of the requirement, pile up mocks that break on every refactor, and give a false sense of safety while the flows that matter stay untested.

- **Integration tests are the priority.** Routers, auth and permissions, validation, SQL and transactions, status codes and cross-component contracts are validated against the real Express + MySQL stack. A service with 30 mocked unit tests can still fail because a query returns a different shape than it expects; only an integration test catches that.
- **Unit tests only where they add clear value**: complex business rules with many combinations (billing and pricing engines, promotion timelines, eligibility), algorithms, parsing and signature verification, and edge cases that would be slow or awkward to reach through HTTP. They also make failures faster to diagnose. Do **not** write unit tests for a trivial CRUD handler or for glue that just loads rows and returns them.
- **Test observable behaviour, not implementation.** Assert on responses, persisted rows and notifications — never on which internal function was called. A test that fails after a behaviour-preserving refactor is a bad test.
- **Few mocks, each with a reason.** Mock only what cannot run for real (the payment provider, Clerk, R2, the clock). Never mock the database in a router test, and do not mock our own modules to isolate a unit that has no reason to be isolated.
- **Never add tests just to raise coverage.** One test that proves a requirement beats five that exercise lines.
- **Every bug fix ships a regression test** that fails before the fix and passes after it. Write it first, watch it fail, then fix.
- **Derive scenarios from the requirement (the issue), not from the code you just wrote.** If the test and the implementation share one misreading, both pass and the behaviour is wrong.
- **Refactors with no functional change add no new tests**; the existing ones must keep passing unchanged. If they had to change, ask whether they were coupled to implementation.

| Change | Tests to add |
|---|---|
| Simple CRUD | Integration tests of the main flows |
| Complex business rule | Unit tests of the combinations **and** one integration test of the flow |
| DB / migration change | Integration tests against real MySQL |
| Auth or permission change | Dedicated integration tests (401, 403, tenant isolation) |
| Bug fix | A regression test that reproduces the bug |
| Behaviour-preserving refactor | None; existing tests must pass untouched |
| Admin / Members App UI | Unit tests only for real logic in pure modules; the flow is covered by the API integration tests (and E2E, if one exists, for a few critical user journeys) |

**Unit tests** have no DB or HTTP dependency: no `createTestGym`, no `cleanupTestGyms`, no `db.end()`; mock external dependencies with `vi.mock` or `vi.spyOn`. Typical candidates: signature verification and payload parsing (e.g. `payments-provider.test.ts`), the `requireModuleAccess` / `requireModuleWrite` permission matrix, `tenantContext` / `centerContext`, pure `domain/` modules.

**Integration tests** exercise the full Express + MySQL stack; all rules below apply to them.

### Rules for every new integration test file

- One file per domain (e.g. `bookings.test.ts`, `members.test.ts`).
- Always call `cleanupTestGyms()` in `afterAll` and `db.end()` last.
- Always create a fresh gym + membership in `beforeAll` — never share state across `describe` blocks.
- Insert DB rows directly via `db.query` for setup; use the HTTP API (`request`) for the action under test.
- Do **not** add a `slug` column to `centers` — it does not exist in the schema.
- **A test file must be independent of every other file.** CI splits the suite into three shards (`vitest --shard=i/3`), each with its own MySQL container, so a file may be run first, alone, or without its neighbours. Create everything the file needs in its own `beforeAll`; never read rows another file wrote, never rely on file order or on seeded residue.

### What to cover for every new router

1. **Tenant isolation** — a resource from gym A returns 404/403 when accessed with gym B's `x-gym-id`.
2. **Auth** — unauthenticated request returns 401; wrong role returns 403.
3. **Happy path** — the main success case returns the expected status and shape.
4. **Key invariants** — e.g. capacity/waitlist for bookings, 409/keep/expire for training plans, soft-delete hidden from list + restore for members.

### cleanupTestGyms dependency order

When adding a new domain that has FKs pointing to `members` or `gyms`, extend `cleanupTestGyms` in `helpers.ts` to delete those rows first. Current order: `bookings → user_membership_services → members → class_sessions → activity_types → products → gyms`. A table whose FK to a catalog table (e.g. `products`) has no `ON DELETE CASCADE` must be deleted before that catalog table, not only before `members`.

## Finishing a task

Before opening the PR, run these checks in order:

1. **Migration review** — if any migration file was added or changed, run the `db-reviewer` agent on it. Fix all BLOCKERs before continuing.

2. **Test files** — follow the *Testing policy* above: integration tests first (for every new router, run the `test-writer` agent to generate `api/src/test/<router>.test.ts`), unit tests only for complex business logic, algorithms and edge cases that pay for themselves, and a regression test for every bug fix. Do not add tests to raise coverage or that merely mirror the implementation. Run `npm test` inside `api/` to confirm all pass.

3. **Doc updates** — check whether the changes warrant updating any `.md` files:
   - `docs/changelog.md` — add the ticket's one `- **Done**: #N (…)` entry at the top of the current month (always).
   - `docs/roadmap.md` — only if the ticket closes or advances an issue listed under *Open work*: update that bullet, the area's Status row, and the open-issue count and date in the Status header. Never append a ticket paragraph here.
   - `docs/architecture.md` — update if new tables, routers, middleware, or patterns were introduced.
   - `docs/feature-patterns.md` — update if a new pattern or template emerged that future tickets should follow.
   - `docs/go-to-production.md` — tick items the ticket completes; add an item to *Launch blockers* only if pro cannot run safely without it, otherwise to the section of its area.
   - `docs/constraints/<area>.md` — add or rewrite the bullet when a hard constraint is established or changed (see *Writing a constraint*). `CLAUDE.md` changes only for a cross-cutting rule or a process change.
   - `docs/rules.md` — whenever a hard-constraint bullet is added or changes what the product does, add or change its plain-language entry (the rule in one sentence, the ticket, the enforcing module). A code-structure-only constraint needs no entry.

   Only update a file if the ticket genuinely changes what it documents. Navigation-only or i18n-only changes rarely need doc updates; new API surface, DB schema, or architectural patterns almost always do.

4. **Sync with origin/main** — run `/finish-feature` (or manually: `git fetch origin && git merge origin/main`). Resolve any conflicts carefully (see the Parallel agents section above). Re-run tests if any conflicts touched API code. The working tree must be clean before opening the PR.

5. **Open the PR** — commit doc changes together with the feature and run `gh pr create --base main` on a branch named `feat/<slug>-<issue-number>`. Include the issue number in the PR title and body (`Closes #N`).
