# Go-to-production requirements

**Status (2026-12-15): `pro` is live with its first gym (EFORGE, since 2026-12-12).** The API,
the admin, the members app and the payment page run on the `pro` hosts (`corback01`,
`corfront01`) and answer at `fitness.cordel.tech` (admin), `members-fitness.cordel.tech`,
`pay-fitness.cordel.tech` and `static-fitness.cordel.tech` (media).
`admin.vdicube.com` / `members.vdicube.com` stay the `dev` environment.

**How to read this file.** Section 0 is the only list to steer by: what must still be true
for `pro` to be safe. Sections 1–6 are the detailed checklists by area; an open item there
that is not repeated in section 0 is an improvement, not a blocker. Section 7 is about
migrations that rewrite existing data: `pro` ran migrations 1–551 on an empty database on
2026-12-03, so an item there about a migration up to 551 applies to `dev` only, while an
item about a later migration applies to `pro` as well.

When a ticket defers something, add it to the section of its area; add it to section 0
only if `pro` cannot run safely without it. Tick items off in the PR that completes them.

## 0. Launch blockers

Checked against GitHub and Grafana on 2026-12-27.

- [ ] **Variables missing in the `pro` environment** (#3898): `TZ`, the five
      `VERIFACTU_SOFTWARE_*`, the secret `COMPLIANCE_CREDENTIALS_ENCRYPTION_KEY`, and the
      hop counts `TRUST_PROXY_HOPS`, `PAYMENT_WEBHOOK_RELAY_HOPS`, `INTERNAL_RUN_RELAY_HOPS`,
      `PUBLIC_REGISTRATION_RELAY_HOPS`. None is set. Without the hop counts every rate limit
      keyed by address keys on the relay, so one client can spend everyone's budget; without
      the VERI*FACTU identification and the encryption key no invoice record is submitted to
      the AEAT. Keep `APP_ENV_LABEL` unset.
- [ ] **Required reviewers on the `pro` environment.** It has a branch policy (only `main`
      deploys); it has no required-reviewers rule, so anyone who can run a workflow can deploy
      to `pro`.
- [ ] **A database backup before every `pro` migration.** `deploy.yml` runs
      `knex migrate:latest` and backs up only the quadlet unit. Take a HeatWave backup (or add
      a backup step to the workflow for `pro`) before a deploy that carries a migration.
- [ ] **A `pro` deploy only from a commit whose CI is green.** A `pro` deploy is a manual
      `workflow_dispatch` that rebuilds the images from the commit it is run on (tag `:pro`;
      the admin and members images carry each environment's build-time values, so `pro`
      never reuses `dev`'s image), and nothing checks that commit's CI. `ci.yml` runs on the
      PR and not on the merged commit, so check the PR that produced it is green, or run
      `ci.yml` on `main` by hand (`gh workflow run ci.yml --ref main`) before dispatching.
- [ ] **A real payment on the live Monei account** (#3902, §5): charge, refund and the
      receipt. Needs an explicit go: it moves real money. A card registration and its webhook
      worked on 2026-12-24.
- [x] **Alerts for the scheduled jobs on `pro`** (#3901): two freshness rules on
      `https://fitness.cordel.tech/api/health/runs`, created 2026-12-27 and sent to the
      `gymdesk-dev` contact point (email to Xavier and Oscar). The jobs themselves run on `pro`
      on their schedule and succeed. Three more rules cover the Members App, the payment page and
      the API's 5xx answers (`docs/payments.md` → Observability today).
- [x] **`pro` API logs reach Grafana Cloud Loki** (#3899, closed 2026-12-27).
- [x] **Clerk Production confirmed** (#3897, closed 2026-12-18): `pro` serves `pk_live_…` for
      `clerk.cordel.tech`, the `clerk.` / `accounts.` / `clkmail.` records point at Clerk, and the
      existing users were moved to their Production ids on 2026-12-10 (the one-off
      `clerk-production-remap.yml`, since deleted).
- [ ] **Base Themes on `pro`.** Cordel → Export / Import refused them (`A theme with this name
      already exists`); since #3917 stage 3 the transfer matches by slug, so re-run the import.
- [ ] **Secrets on the command line.** The units passed each variable as an `Environment=`
      line, which journald records in `_CMDLINE` and ships to Loki (§1). The deploys now write
      them to a private file instead. Left, on `dev` and `pro`: deploy the four apps with this
      change, check that new `podman run` entries show `--env-file` and no value, and only then
      rotate the keys, stop shipping `_CMDLINE` and delete the stored lines.
- [ ] **Data migrations after 551 that rewrite existing rows** (§7): run each one's
      follow-up on `pro` if `pro` has received that migration, e.g. #4206 stage 3
      (migration 558, `npm run merchandise:grant-plans`), and the #3952 time-zone check.

Done for the first deployment (2026-12-03 → 2026-12-12): runner labels, one-level host
names for TLS, the four quadlet units on the `:pro` tag, the runner smoke test, migrations
1–551 from zero, the two superadmins, every Base catalogue but the Base Themes, the first gym.

## 1. Environment and secrets

- [x] **Workflows parametrised by GitHub environment** (#784). `billing-run.yml`,
      `recurring-booking-run.yml`, `deploy.yml`, `deploy-admin.yml`, `deploy-member.yml`
      and `deploy-payment.yml` take a `workflow_dispatch` input `environment` (`dev` |
      `pro`, default `dev` — the production environment is named **`pro`**, and the choice
      offered `production` until 2026-10-06, an environment that does not exist) and run in `${{ inputs.environment || 'dev' }}`, so a
      schedule or a push to `main` still targets `dev` until the steps below are done. The
      two scheduled workflows read their host from the environment **variable**
      `vars.API_BASE_URL` and go red with an explicit error when it is missing — there is no
      hardcoded fallback. `ci.yml` and `debug-vps.yml` stay on `dev`.
- [ ] **Owner steps for #784, in this order** (GitHub Settings — no repo change except 3):
  1. [ ] Add the variable **`API_BASE_URL`** (`https://api.vdicube.com`) to the **`dev`**
         environment's *variables* (not secrets). It must exist before the #784 PR merges,
         or the next nightly billing and recurring booking runs fail at their first step.
  2. [ ] Create the **`pro`** environment (Settings → Environments) — created 2026-10-04 with
         the internal-job secrets (now the single `INTERNAL_JOBS_SECRET`); still to confirm: every secret
         the four deploy workflows read, the variable `API_BASE_URL` (the production API's
         origin) plus the other variables the deploy workflows read, **required reviewers**
         for deployments, and a deployment branch rule allowing **`main` only**. That
         includes the payment URL variables `PAYMENT_PAGE_URL`, `PAYMENT_NOTIFICATION_URL`,
         `PAYMENT_OK_URL` and `PAYMENT_KO_URL` with the **production** hosts — `deploy.yml`
         reads them per environment (they were `*.vdicube.com` literals until 2026-09-27) and
         refuses to deploy while any is empty. The two return URLs take **no locale
         segment** (`https://<members host>/payment/success`, not `/es/payment/success`):
         they are one value for every member, and the Members App's middleware is what
         localizes the landing (#1081, `docs/payments.md` §A4).
  3. [ ] In `billing-run.yml`, `recurring-booking-run.yml` and `booking-reminder-run.yml`,
         change the one line marked `# #784: switch to 'pro' once that environment carries
         live gyms` from `${{ inputs.environment || 'dev' }}` to
         `${{ inputs.environment || 'pro' }}`. From then on the schedules target `pro` only and `dev` is run by manual
         dispatch (the input still defaults to `dev`).
  4. [ ] **Route the `pro` environment's failure notifications to the people who
         act on payments** (#784 §3). The environment is the alerting channel (#778): a
         nightly run that fails a charge, or does not execute at all, turns `billing-run.yml`
         red, and the email goes to whoever GitHub notifies for that workflow — by default
         the committer of the last workflow change. This is a GitHub notification setting,
         not a repo file, so nothing in the repository can verify it.
- [ ] **Set the two application-title variables per environment** (#1114). `APP_ENV_LABEL`
      and `APP_BRAND_NAME` are GitHub environment **variables** (not secrets), passed by
      `deploy-admin.yml` / `deploy-member.yml` as the `NEXT_PUBLIC_APP_ENV_LABEL` /
      `NEXT_PUBLIC_APP_BRAND_NAME` build args and composed with each app's own role into the
      browser title:
  - [ ] `dev`: `APP_ENV_LABEL=Dev`, `APP_BRAND_NAME=Cordel.tech Fitness` ⇒
        `(Dev) Admin - Cordel.tech Fitness` and `(Dev) Members - Cordel.tech Fitness`.
  - [ ] `production`: `APP_ENV_LABEL` **empty or absent**, `APP_BRAND_NAME=Cordel.tech` ⇒
        `Admin - Cordel.tech` and `Members - Cordel.tech`. A production build carrying the
        label would title every tab `(Dev) …`.
  - Neither has a code default, so until they are set the titles read `Admin` / `Members`
    alone — correct but unbranded, and never the retired `Gymdesk`. Both are baked in at
    **build time** like `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, so changing either needs a
    rebuild of that app's image, not a container restart.
- [ ] Runtime env stays GitHub-sourced: `deploy.yml` writes it into the Podman quadlet on
      every deploy. Do not hand-edit the VPS. Any env var added for production must also be
      forwarded in the workflow's `env:` / `envs:` / heredoc block, or it never reaches the
      container.
- [ ] **Set the OCI Document Understanding credentials on `dev`** (#4829). GitHub environment `dev`:
      variables `OCI_TENANCY_OCID`, `OCI_USER_OCID`, `OCI_FINGERPRINT`, `OCI_REGION`,
      `OCI_COMPARTMENT_OCID`; secret `OCI_PRIVATE_KEY` (the PEM as it is), and
      `OCI_PRIVATE_KEY_PASSPHRASE` only if the key has one. Then run *Deploy API* and look for
      `OCI authentication OK` at the end of its log. Not a `pro` blocker: `deploy.yml` hands
      these to `dev` alone.
- [ ] **Create `COMPLIANCE_CREDENTIALS_ENCRYPTION_KEY` per environment** (#2647 stage 3). A GitHub
      **secret** (forwarded by `deploy.yml`): 32 random bytes, base64 (`openssl rand -base64 32`),
      a different one for dev and pro. It encrypts every uploaded tax-authority certificate and
      its password before they reach the private bucket; with it unset, certificate uploads
      answer 503. Keep a copy in the owner's password manager: losing or changing it makes every
      stored certificate unreadable (the gyms must upload them again). The private bucket
      (`CLOUDFLARE_R2_PRIVATE_*`, #2567) must be configured too.
- [ ] **Create `PAYMENT_TOKENS_ENCRYPTION_KEY` per environment, before deploying #4860, then encrypt the
      stored cards** (#4688, #4860). In `dev` first, then in `pro` with an explicit go: (1) create the
      GitHub **secret** if the environment has none (`openssl rand -base64 32`, a different one per
      environment and different from the other keys) and keep a copy in the owner's password manager;
      never replace one already in use; (2) deploy the code and migration 610, outside the nightly
      billing run; (3) from the VPS run `node dist/scripts/encrypt-payment-tokens.js` (a dry run that
      prints counts), then with `--execute`: it gives each gym with saved cards its own key; (4) check
      a recurring charge. **Without the secret, payments are recorded but new cards are not saved**,
      so automated payments cannot be set up. **Losing or changing it means every member has to enter
      their card again**; *Rotate key* in Cordel → Gyms → [Gym] replaces a gym's own key, not this
      secret. Never deploy an API image from before #4688: it would send the encrypted value to MONEI.
- [ ] **Create `FINANCIAL_DATA_ENCRYPTION_KEY` per environment** (#4828 stage 4). A GitHub **secret**
      (forwarded by `deploy.yml`): `openssl rand -base64 32`, a different one per environment and
      different from the other keys. **Before deploying, save a copy** in the owner's password manager:
      losing or changing it makes every supplier IBAN unreadable. Until it exists, adding a supplier's
      bank account answers 503; nothing is stored in plain text. Needed before turning on
      `finance.expenses.suppliers`. *Rotate key* in Cordel → Gyms → [Gym] replaces a gym's own key, not
      this secret; a database backup from before a rotation still holds the old key, encrypted.
- [ ] **Create `PERSONAL_DATA_ENCRYPTION_KEY` per environment, then encrypt the stored personal data** (#4784).
      In `dev` first, then in `pro` with an explicit go: (1) deploy the code and migration 597;
      (2) create the GitHub **secret** (`openssl rand -base64 32`, a different one per environment and
      different from the other keys), and **before deploying, save a copy** in the owner's password
      manager with the environment's name and the date, and read it back from there: GitHub never shows
      a secret again; (3) deploy the API so it receives the key; (4) from the VPS run
      `node dist/scripts/encrypt-personal-data.js` (a dry run that prints counts), then with `--execute`,
      and again without it: it must report 0 left; (5) open a Member and a Staff record, and search a
      Member by document number. Until the key exists the values are stored in plain text and everything
      works as before. **Losing or changing the key makes every document number and note unreadable, with
      no way to recover them.** Database backups from before step 4 still hold them in plain text until
      they expire. After the key is in use, never deploy an API image from before #4784: it would show
      the encrypted text and could save over it; migration 597 also refuses to roll back from then on.
- [ ] **Turn on the personal data retention per environment** (#4783). First, whoever is responsible for
      data protection confirms the two periods (90 days and 5 years by default; GitHub variables
      `PERSONAL_DATA_ERASE_AFTER_DAYS` and `PERSONAL_DATA_ANONYMIZE_AFTER_YEARS`). Then run *Personal data
      retention* in a Sandbox from Cordel → Jobs and read its report: it lists who would be erased. Then
      set the GitHub **variable** `PERSONAL_DATA_RETENTION_ENABLED=true` and deploy the API. **What it
      removes cannot be recovered**, and after the first erasure (the Recycle Bin's own button included)
      never deploy an API image from before #4783: it would let an erased record be restored.
- [ ] **Set `VERIFACTU_ENVIRONMENT=production` on the `pro` environment** (#2648 stage 3). A GitHub variable forwarded by `deploy.yml`; unset means `test`, so a VERI*FACTU invoice issued on `pro` would print a QR pointing at AEAT's test service (`prewww2.aeat.es`). Leave `dev` unset.
- [ ] **Turn the nightly VERI*FACTU submission back on before a gym enables VERI*FACTU.** `verifactu-submission.yml` was disabled in GitHub on 2026-12-26, for `dev` and `pro`: no gym uses it yet and nothing was pending. While it is off, a gym that enables the integration still gets its records written with each invoice, but they are not sent to the AEAT. Re-enable it with `gh workflow enable verifactu-submission.yml` (or Actions → *VERI\*FACTU Submission* → *Enable workflow*). Remove `paused` from its `SYSTEM_JOBS` entry (`api/src/domain/systemJobs.ts`) then, so Cordel → Jobs reports it when it is late. Until then it can be run from Cordel → Jobs, one pass per run.
- [ ] **Declare the VERI*FACTU software and pass AEAT's test service** (#2648 stage 4). Set the GitHub variables `VERIFACTU_SOFTWARE_PRODUCER_NAME`, `VERIFACTU_SOFTWARE_PRODUCER_NIF`, `VERIFACTU_SOFTWARE_NAME`, `VERIFACTU_SOFTWARE_ID` (2 characters) and `VERIFACTU_SOFTWARE_VERSION` on each environment (forwarded by `deploy.yml`); until then nothing is submitted. Before `pro`: on `dev` (`VERIFACTU_ENVIRONMENT` unset = AEAT test), upload a real test certificate in Tax & Compliance, mark the integration `authorized`, issue a simplified, a full and a rectifying invoice, run *VERI\*FACTU Submission* by hand (`verifactu-submission.yml`, or Cordel → Jobs; it is nightly since #4528) and check each record reaches `accepted` in `verifactu_records` (the request and AEAT's answer are in `verifactu_submissions`). The XML was built from the published XSDs and has not yet been sent to AEAT; adjust from what the test service answers. The software producer's declaración responsable is a legal step outside the code.
- [x] `NODE_ENV=production` in the API container — `deploy.yml` already sets it
      (`APP_NODE_ENV`), keep it when adding the production target.
- [ ] A production MySQL database, migrated with `npm run db:migrate`. **Do not run
      `npm run db:seed` against it** (see §3).
- [ ] **Confirm the HeatWave schema's default collation matches dev** (`utf8mb4_0900_ai_ci`).
      Migration 166 reads `nutrition_library_items.name`'s collation and pins the
      translations table's `name` to it, because the two are `COALESCE`d on every
      nutrition read — but no HeatWave instance has been migrated yet, so this has only
      been verified locally (#643). If migration 166 aborts with an "unexpected
      charset/collation" error, that is this check failing loudly rather than the
      nutrition endpoints breaking at runtime.
- [x] **Set `INTERNAL_JOBS_SECRET`** in the API's environment and as the
      GitHub secret of the same name (#647 stage 4; since the unification it is the one
      secret every internal job route takes, replacing `BILLING_`, `RECURRING_BOOKINGS_`
      and `BOOKING_REMINDERS_INTERNAL_SECRET`). `deploy.yml` forwards it; the
      `production` environment gets its own values when it is created (§1, #784). `POST /recurring-bookings/run`
      returns 401 to everyone while it is unset — including the nightly
      `.github/workflows/recurring-booking-run.yml` — so the rolling 2-month booking
      window silently stops advancing rather than failing loudly.
- [ ] **Rotate `INTERNAL_JOBS_SECRET`** (#783).
      Until #783 the billing secret was only reachable from GitHub Actions' IP ranges; with
      the allowlist gone both endpoints answer the whole internet, so launch on values
      nobody has seen. Per secret: generate a fresh value (`openssl rand -hex 32`), set it
      **in both places in one sitting** — the GitHub environment secret the workflow sends
      (Settings → Environments → `dev`/`production` → `INTERNAL_JOBS_SECRET`, read by
      every scheduled job workflow) and the API's runtime env — then redeploy the API
      (`deploy.yml`, which regenerates the API's environment file from GitHub and
      restarts `fitness-api`) and trigger each run workflow by hand (`workflow_dispatch`)
      to confirm a green run, not a 401. Rotate outside the 03:00/06:00/10:00 UTC run
      windows, since a half-rotated pair 401s the nightly run. Since 2026-09-27 `deploy.yml`
      forwards both secrets from the job's GitHub environment into the API's
      environment file and refuses to deploy while either is empty, so "the API's
      runtime env" *is* the GitHub secret — updating it and redeploying is the whole API
      side. Before that date neither secret existed on either side and every nightly run
      answered 401 (no MIT charge ran on `dev`). The `dev` values were generated fresh on
      2026-09-27 and have never been displayed; what remains for launch is giving
      `production` its own.
- [x] ~~**Run `npm run memberships:multi-active` before migration 213 — and read what it
      says** (#956).~~ Retired by #2125 M6b-11: a member may hold several live plans since #2125 stage 3, and the report is gone. The rest of this item is kept as history. 213 restores the one-active-Membership-per-Member UNIQUE index, and
      it cannot be created while a Member owns two live rows, so the migration cancels
      all but their current one first (`active` before `paused`, then the latest
      `starts_at`, then the latest `id`) with `closed_at` and `ends_at` stamped and a
      `status_changed` ledger row each. That is the one destructive step in the ticket
      and it is **not reversible** — a swept row is indistinguishable from one an admin
      closed, which is why `down()` only puts the narrower index back. The report is
      read-only and lists exactly what the sweep will do, naming the keeper per Member,
      so run it, decide whether the keeper it picked is the one that gym wants, and fix
      the exceptions by hand *before* migrating. Its second half lists the Members
      covered by two live plans without owning either (a family plan somebody else owns
      plus one of their own): the index is keyed on the owner, so the sweep deliberately
      leaves those and the API refuses only their *next* assignment — resolving them is
      a per-gym decision and no migration can take it. Its third half lists any live
      assignment with **no `gym_id`** (the column is nullable there and NOT NULL on
      `billing_events`): migration 213 refuses to run while one exists, naming the ids,
      because the ledger row its sweep writes needs a gym — set `gym_id` on those rows
      or close them first. Every row the sweep cancels carries
      `Migration 213 (#956): superseded by assignment #N` in its `billing_events.notes`,
      which is the only way to tell one apart from an assignment an admin closed, so
      keep it in mind if the sweep has to be unpicked by hand. The index swap itself is
      two statements, `ADD` before `DROP` so a failure leaves the old constraint standing
      rather than none, both asserted `ALGORITHM=INPLACE, LOCK=NONE` — so a server that
      could only do it by rebuilding `user_memberships` fails loudly instead. A
      maintenance window is wanted for the sweep's locks (it is a full scan of
      `user_memberships`, which carries no index on `status`) rather than for the DDL.
- [ ] **Give the production bucket a public origin and set `CLOUDFLARE_R2_PUBLIC_URL`** (#713, #725).
      Every media URL the API hands to the apps is built on that variable, and the browser fetches it
      unauthenticated. Without it the URL falls back to `${CLOUDFLARE_R2_ENDPOINT}/${CLOUDFLARE_R2_BUCKET}/<key>`,
      the S3 API endpoint, which answers `400 Authorization`: every image renders broken, and every Members
      App background shows the theme colour instead. Connect a custom domain to the production bucket in the
      Cloudflare account that owns it (r2.dev is rate-limited and meant for development only), put that
      origin in the `CLOUDFLARE_R2_PUBLIC_URL` variable of the GitHub **environment** the deploy runs in
      (`dev` today; a repository-level variable is not read) with no trailing slash and no bucket name,
      and redeploy. **Never point `CLOUDFLARE_R2_ENDPOINT` at the public origin**: the API uploads through
      that variable, and a public origin cannot accept an S3 write. `GET /themes/:id/logo` keeps working
      either way, because it reads the object with the deployment's credentials.
- [ ] **Confirm the R2 objects under `themes/<theme>/members_app/` are publicly readable too** (#725). The
      Members App backgrounds are fetched by the member's browser directly from
      the public origin and, unlike the logo, have **no API route that serves the bytes**: a missing public
      origin means a theme colour where the artwork should be, not a broken image. Setting
      `CLOUDFLARE_R2_PUBLIC_URL`, as in the item above, covers both.
- [ ] **Create the `cordel/` tree by hand in the Cloudflare console** (#1035 §2/§10). Gym Bucket
      Initialization has never written it and must not: the platform tree — `cordel/nutrition/`,
      `cordel/goals/`, `cordel/exercises/images/` and `cordel/themes/` — is yours to create. Nothing breaks
      without it, because R2 has no directories and the platform upload routes write their own markers on
      first use; this is so the bucket browser shows the tree before anything has been uploaded.
- [ ] **Load the Base Exercise descriptions** (#1608), after the catalogue import: run `exercises:backfill-descriptions` (from the deployed image on the VPS: `node dist/scripts/backfill-exercise-descriptions.js`;
      its workflow was removed) once as the default dry run, read the report, then again with `--execute`. Existing non-empty values are never overwritten; the run ends with a completeness line and fails if any Base
      Exercise still lacks one of its six values.
- [ ] **Import the Base Exercise catalogue** (#964): run the importer from the VPS against that environment's database
      (`node dist/scripts/import-free-exercise-db.js`; its workflow was removed) — the same reason migrations run there,
      since the database is VCN-private — using the API image already deployed, so deploy first if the host has none. Locally the same thing is `cd api && npm run exercises:import-free-db`
      against whatever `api/.env` points at. It needs no `CLOUDFLARE_R2_*` credentials — the import stores no
      image at all — but it does need outbound HTTPS to fetch the dataset, or a local copy passed with
      `--from <file>` (set `FREE_EXERCISE_DB_URL`, or the workflow's `dataset_url` input, if you mirror it).
      The workflow's `dry_run` defaults to **true**: it prints the same report without writing, so the first
      dispatch is always a rehearsal and the real import is a second one with the box unticked.
      The run is idempotent (a second pass reports every exercise *unchanged*), never aborts on one
      record, and exits non-zero if anything failed. **Read the report**:
      `Potential duplicates` are Base Exercises whose name or slug the dataset claims but which carry
      another source id — nothing is merged, they are yours to reconcile — and `New muscles created` lists
      any muscle key stored on a link that `MUSCLE_KEYS` does not offer yet, which needs a code change
      (the list plus a `muscles.<key>` label in all three locales) before the picker shows it. Re-run it
      after the dataset gains exercises; it will not touch a name or description an administrator edited,
      nor re-create a Base Exercise somebody deleted.
- [ ] **Populate the Base Nutrition Library images** (#715): `cd api && npm run nutrition:base-images`
      against the real database, with the `CLOUDFLARE_R2_*` variables set. The PR that landed
      the feature could not do it — a PR session has neither the platform's base library nor R2
      credentials — so every base food created before that run has `image_url = NULL` and its card
      shows "No image yet" until this is run. It is idempotent (a food that already has an image is
      skipped), never aborts on one failure, and prints discovered / already present / generated /
      uploaded / failed with each failure's food id and name; re-run it after adding base foods, or
      pass `--only <ids>`. **Review the artwork before accepting it**: with no `--from <dir>` the
      script renders a consistent stylized form per food, not a photograph of it — supply real
      artwork with `--from`, or replace individual foods later with **Upload Image** on the expanded
      card (512×512 transparent PNG).
      **Real artwork exists for all 32 base foods and must be uploaded too.** A set of 512×512
      transparent PNGs was produced in October 2026, one per base food, each already passing the upload
      route's checks (PNG signature, exactly 512×512, alpha channel). The pictures were generated with
      Gemini on a flat `#FF00FF` backdrop and keyed to transparency afterwards — asking for a
      "transparent" background paints a checkerboard into the picture instead. Pass that folder as
      `--from` so the run uses it instead of the generated placeholders. The files are named after the
      food (`Salmon.png`, `Brown-Rice.png`, `Sweet-Potatoes.png`), which the script matches by
      sanitized name, so they still apply if the production ids differ from the development ones. A
      food with no matching file falls back to the generated form without any warning, so run it with
      `--dry-run` first, which lists each food as `supplied` or `generated`, and check that the
      `supplied` count reads 32. The images are not in the repository; the set currently lives outside
      it as `~/Downloads/base-nutrition-images-gemini/` on the machine it was prepared on, so move it
      somewhere durable before this step. The development deployment (admin.vdicube.com) already has
      all 32 (uploaded 11 October 2026 through **Upload Image** and checked against the published
      objects); production does not, and has no public origin yet either — see the
      `CLOUDFLARE_R2_PUBLIC_URL` item above, without which the stored URLs do not load in a browser.
- [ ] **Upload the Base Exercise images** (#716). Unlike the base foods above there is deliberately
      no generator and no backfill script: the ticket's own answer put generating the artwork out of
      scope, so every Base Exercise has `image_url = NULL` and its expanded card reads "No image yet"
      until an administrator uploads a master on Cordel → Base Exercises (**Upload Image**, a
      2048×2048 transparent PNG — the 512×512 thumbnail is made from it in the browser). The upload
      needs the `CLOUDFLARE_R2_*` variables set; without them the route answers 503 and nothing is
      written. Nothing falls back to another image, so a Gym Exercise imported before its base
      exercise has artwork carries no image either — re-importing (#719 part 3) is what picks it up.
- [ ] **Upload the Base Exercise videos** (#717). Same story as the images above and for the same
      reason: no generator, no backfill, so every Base Exercise has `video_url = NULL` (or an
      external link someone typed) until an administrator uploads an MP4 on Cordel → Base
      Exercises (**Upload Video**; the 512×512 poster is captured from the clip in the browser).
      Needs the `CLOUDFLARE_R2_*` variables, and `EXERCISE_VIDEO_MAX_MB` if 50 MB is the wrong
      ceiling for this deployment — the upload is buffered in the API process, so that number is
      also a memory budget per request. Nothing falls back to another video, so a Gym Exercise
      imported before its base exercise has one carries none either; re-importing (#719 part 3)
      is what picks it up, and it is what a System poster comes from.
- [ ] **Set `SUPPORTED_LOCALES` / `DEFAULT_LOCALE` explicitly** in the API's production env
      (#643). Both default to `en,es,ca` / `en`, which matches the apps' next-intl
      configuration today — if a locale is ever added to the frontends, the API must be
      updated in the same deploy or the new language will silently fall back to English.

- [x] **The API's own logs reach Grafana Cloud Loki** (#1186; checked on `dev` and `pro` 2026-12-27): `fitness-api.container` named
      no log driver, so its stdout never reached the journal the Fleet collector reads, while
      corfront's units carry `LogDriver=journald`. `deploy.yml` writes that line into the unit
      on every deploy (with #1192's env-file change). Verify after the next API deploy with
      `{host="corback"} |= "request completed"` in Explore.
- [ ] **Clean up after the `_CMDLINE` secret leak** (#1192, found 2026-10-07). Until #1192,
      `deploy.yml` wrote the API's environment as inline quadlet `Environment=` lines, which
      quadlet passes as `podman run --env KEY=value`; journald records that command line in the
      `_CMDLINE` field of podman's own entries, and the Fleet pipeline `policy_alloy_fleet_writer`
      (`loki.source.journal`, `format_as_json = true`) ships whole entries to Grafana Cloud Loki.
      Every dev API secret — and the migrations user's `DATABASE_URL` — has been readable in Loki
      since #448 (2026-09-08). #1192 stopped new
      copies (env file + `-e NAME`), #1619 brought the inline lines back to match corfront, and
      every deploy workflow now writes an env file on both hosts. Owner steps, on each environment:
      1. [ ] **Rotate** every value the API container received: the database password(s),
             `CLOUDFLARE_R2_SECRET_ACCESS_KEY`, `CLERK_SECRET_KEY`, `CLERK_WEBHOOK_SIGNING_SECRET`,
             `MONEI_API_KEY`, `MONEI_WEBHOOK_SECRET`, the three `*_INTERNAL_SECRET`s and
             `DATABASE_URL_MIGRATIONS` (retired by #3723: rotate `CORDEL_FITNESS_DB_DEPLOY_PASSWORD`
             instead) — after the env-file deploys are live there, so the new values do not leak
             the same way.
      2. [ ] **Stop shipping `_CMDLINE`** in the Fleet pipeline, so a future process that does take
             a secret on its command line cannot leak it either (e.g. a `stage.template`/`stage.output`
             that keeps `MESSAGE` and the fields the pipeline labels, or a `stage.drop` on `_CMDLINE`).
      3. [ ] **Delete the stored lines** with a Grafana Cloud Loki deletion request for
             `{host=~"corback|corback01|corfront|corfront01"} |= "_CMDLINE" |= "--env"` over the
             affected period.

## 2. Clerk production instance

Clerk Development and Production instances are separate: users, user ids and metadata do
**not** carry over.

- [ ] Create the Clerk Production instance and configure its domain / DNS records.
- [ ] API: `CLERK_SECRET_KEY` (`sk_live_…`), `CLERK_PUBLISHABLE_KEY` (`pk_live_…`).
- [ ] Re-create the Clerk webhook endpoint on the production instance, subscribed to **`user.created` and `user.deleted`** (#709),
      and set its `CLERK_WEBHOOK_SIGNING_SECRET`. **(#1085)** Its URL is the **admin app's** relay, not the API:
      `https://fitness.cordel.tech/api/webhooks/clerk` on pro (`https://admin.vdicube.com/api/webhooks/clerk` on dev).
      The admin container therefore needs `CORDEL_FITNESS_API_URL` pointing at the API (its hostname may stay public: #1087 allows only corfront through) — the relay
      forwards the raw body and the three `svix-*` headers byte for byte and the API still verifies the signature, so the
      signing secret does not change and never leaves the API. After pointing the endpoint at the new URL, send a test
      event from the Clerk dashboard and confirm a **2xx**: a 404 means the admin app has not been redeployed with the
      route, a 401 or a redirect to `/en/…` means the middleware exemption is missing, and a 502 means
      `CORDEL_FITNESS_API_URL` is wrong. Anything missed in the switch-over is replayable from the endpoint's
      *Replay → Replay missing messages*.
  - [ ] **pro** (Clerk Production instance): Dashboard → Configure → Webhooks → Add Endpoint →
        `https://fitness.cordel.tech/api/webhooks/clerk`, events `user.created` + `user.deleted`, **enabled**. Copy the
        endpoint's signing secret into the pro API's `CLERK_WEBHOOK_SIGNING_SECRET` (GitHub secret → `deploy.yml`) and
        redeploy the API. Confirm the **pro admin container** has `CORDEL_FITNESS_API_URL` set to the pro API's
        internal address, then send a test event and confirm a 2xx. Do not leave a second endpoint pointing at the
        API directly (`https://api.cordel.tech/webhooks/clerk`): both would deliver every event.
  - [ ] **dev** (Clerk Development instance): edit the existing endpoint's URL to
        `https://admin.vdicube.com/api/webhooks/clerk`; its signing secret does not change. Send a test event and
        confirm a 2xx.
- [ ] Recreate the customised *Invitation* email template (Spanish/Catalan/English via `lang`
      conditionals — see `docs/wordpress-integration.md`) on the production instance; templates
      belong to each instance and are not copied over. Custom templates are a Clerk **premium**
      feature: free on Development, a paid plan on Production.
- [ ] **Invitation emails land in Spam** (seen on Development, 2026-10-04: a member invited at
      an ordinary Gmail address found it in Spam). Clerk sends from its own shared domain there.
      Before inviting real members, configure a sending domain of ours with SPF/DKIM on the
      production instance, and re-test with Gmail and Outlook. See §6 (mobile app) — an
      invitation the member never finds is the only way into the app.
- [ ] Admin and member apps: `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` is a Docker build `ARG`,
      baked in at **build time** — the production images must be built with the `pk_live_…`
      key; changing a runtime variable is not enough.
- [ ] **Session lifetime.** Clerk ends every session a fixed time after sign-in (Configure →
      Sessions → *Maximum lifetime*, default 7 days), however active the user is, and each
      browser runs its own clock, so a user on several devices is asked to sign in again
      almost daily (measured on a real Development user, September 2026). Changing it on
      Production is a paid-plan feature: decide the value and the plan before launch.

### Google sign-in (custom OAuth credentials)

Development already signs in with our own Google OAuth client instead of Clerk's shared one
(which shows "Clerk" on Google's page and asks for consent on every sign-in). It lives in
Google Cloud project **Cordel Fitness Pro** (`cordel-fitness-pro`, owner `xavier.egea@gmail.com`),
OAuth client **Clerk sign-in**, app published (*In production*, External). Production reuses the
same project and client:

- [ ] Clerk Production → SSO connections → Google → **Use custom credentials**: paste the same
      Client ID and secret (Google shows the secret once, so keep a copy somewhere safe).
- [ ] Google client *Clerk sign-in* → add Production's redirect URI
      (`https://clerk.<prod-domain>/v1/oauth_callback`, exactly as Clerk shows it).
- [ ] Google **Branding**: home page and privacy policy link on the production domain
      (`https://admin.<prod-domain>/privacy`; the page ships with the admin app, #921), and add
      `<prod-domain>` to *Authorized domains*. `vdicube.com` is **not** the production domain.
- [ ] **Brand verification**, so Google's page says "Cordel Fitness Pro" instead of a domain. Until
      then Google shows the redirect domain (today `accounts.dev`, Clerk's Development host).
      Verification requires proving ownership of **every** authorized domain, so first remove
      `vdicube.com` and `accounts.dev` (this breaks custom-credential Google sign-in on the
      Development instance: switch it back to Clerk's shared credentials), verify
      `<prod-domain>` in Google Search Console, then Google Auth Platform → Verification Center →
      *Verify branding*. Uploading a logo also requires verification.

## 3. First superadmin (bootstrap)

Platform superadmin is **not** a database row. It is Clerk user metadata:
`publicMetadata.platform_role === 'superadmin'`, checked by `requireSuperadmin` and
`tenantContext` (`api/src/infra/tenantContext.ts`). `publicMetadata` can only be written
with the Clerk secret key, so a user cannot grant it to themselves from a browser.

The app has no way to give or remove the role, so every superadmin, the first one included,
is created in the Clerk Dashboard, once per Clerk instance:

1. Sign up in the production admin app so your user exists in the production Clerk instance.
2. In the [Clerk Dashboard](https://dashboard.clerk.com) (production instance) → **Users** →
   your user → **Metadata** → **Public**, set:

   ```json
   { "platform_role": "superadmin" }
   ```

3. Reload the admin app (sign out and back in if the role does not show). `/platform/*`
   and **System → Users** are now available.

After that:

- **More superadmins** — the person signs up first, then repeat step 2 for their user.
  **System → Users** lists who has the role. To remove it, delete `platform_role` from the
  user's public metadata, and keep at least one superadmin. A pending invitation sent by an
  earlier version of the app still carries the role: revoke it under **Invitations**.
- **Gyms** — `POST /platform/gyms` (creates the gym and its first Center).

- [ ] First production superadmin created via the Clerk Dashboard.
- [ ] At least **two** superadmins exist before launch, so losing one account does not lock
      the platform out (recovery would otherwise mean going back to the Clerk Dashboard).

### Why not `npm run db:seed`?

`api/src/infra/seed.ts` does set `platform_role` for `SEED_USER_ID`, but it is a **local /
dev** tool: it also upserts a placeholder gym (`My Gym`, slug `my-gym`) and makes the seed
user its admin. That gym does not belong in a production database. Use the dashboard step
above instead.

There is deliberately no HTTP bootstrap endpoint. The old unauthenticated
`POST /dev/seed-gym` was removed in #600 and must not come back in any form.

## 4. API surface

- [ ] Every route mounted in `api/src/app.ts` goes through `requireAuth()` unless it is
      deliberately public: `/health`, `/public`, `/payment-page`, `/billing`,
      `/promotion-lifecycle` and `/recurring-bookings` (`X-Internal-Secret` + the per-route
      internal-run limiter, #783 — no IP restriction), `/themes`, and the two `/webhooks/*`
      routes (signature-verified). Re-audit this list before launch. Note that three of
      them are no longer called from outside at all: Monei posts to the payment app
      (#1083), Clerk to the admin app (#1085) and the nightly workflows to the admin app's
      `/api/internal` (#1086), each of which relays to the API — so what is still owed is
      not loosening any of these but deciding whether the API's own host stays reachable
      (#1087).
- [x] `/docs` (Swagger UI) is not served in production.
- [ ] **Close out `js/missing-rate-limiting`** (#767): `/products` and `/taxes`
      carried `// lgtm[js/missing-rate-limiting]` comments that suppressed nothing (inline
      suppression is inert here — see *Code scanning* in `docs/architecture.md`), and
      removing them leaves the alerts, if any are open, visible again. They are false
      positives: `app.ts` applies a global `apiLimiter` (`API_RATE_LIMIT_MAX` requests / 15 min, per
      signed-in person or, unauthenticated, per IP — #1395)
      with `app.use()` before every route, so no route is unthrottled — the `as any` cast
      the limiter needs is the most likely reason CodeQL does not see it. If the rule has
      open alerts, dismiss them with that reasoning rather than bolting a second limiter
      onto two routes; if it has none, nothing is owed. Worth deciding before launch either
      way, since 500/15 min is a *global* default nobody has tuned per route.
- [ ] **Move website registrations onto the admin relay** (#1175), per environment, before
      #1087 closes the API host:
      1. Set the GitHub variable **`PUBLIC_REGISTRATION_BASE_URL`** to the admin relay base
         (`https://admin.vdicube.com/api` on `dev`, `https://fitness.cordel.tech/api` on `pro`)
         and redeploy the API; Website Integration then shows
         `…/api/public/gyms/<gymRef>/registrations`. Until it is set the page shows the path
         alone, which is still better than the pay-host URL it showed after #1083.
      2. Set **`PUBLIC_REGISTRATION_RELAY_HOPS`** (GitHub variable) to the number of proxies
         between the admin relay and the API — `1` if the relay reaches the API through
         corback's Traefik, `0` if it reaches the container directly — or every gym's website
         shares one 60/hour budget. Same question as `INTERNAL_RUN_RELAY_HOPS` (§4b).
      3. With an admin app carrying the route deployed, send the health-check probe
         (`{"name":"test","email":""}` with a gym's key) through the relay: `200`.
      4. Tell every gym with a key (`SELECT id, name FROM gyms WHERE website_api_key_prefix IS
         NOT NULL`) to replace its WordPress endpoint with the one on its Website Integration
         page, and confirm each with the probe.
- [ ] If the **admin** app's Content-Security-Policy ever limits images or scripts (today it
      only sets `frame-ancestors`, `base-uri` and `object-src`), its `img-src` must allow
      `https://img.youtube.com` — workout exercise rows load a YouTube poster from there
      for an exercise whose video is a YouTube link (#720) — plus the R2 endpoint that
      serves uploaded exercise images.

- [ ] The same applies to the **member** app, with two more directives: My Training Plan
      shows the same exercise media (#723), so `img-src` needs `https://img.youtube.com`
      and the R2 endpoint, `frame-src` needs `https://www.youtube-nocookie.com` (the
      video viewer's embed) and `media-src` needs the R2 endpoint (a video stored as an
      object plays in a `<video>` element).

## 4b. Scheduled runs (GitHub Actions)

The nightly billing run, the recurring booking run and (#1113) the quarter-hourly booking
reminder run are triggered by GitHub Actions,
which is a deliberate decision (2026-09-26: keep the trigger, make the API and the
workflows robust to its delays) rather than a placeholder. These are the pieces of that
hardening:

- [x] **One completed run per UTC date, not 23 hours since the last start** (#780).
      `billing_run_log` and `recurring_booking_run_log` are histories now (migration 193,
      one row per run with `run_date`, `status`, `started_at`/`finished_at` and the run's
      counters), and `POST /billing/run` / `POST /recurring-bookings/run` refuse only when
      a run for today's UTC date has already **completed**. A late cron no longer skips a
      day, and a crashed run no longer locks one — the row is closed as `failed`, and a
      row left `in_progress` past `STALE_RUN_MINUTES` (30) is taken over. An attempt that
      finds today's run already done answers `200 { skipped_reason:
      'already_completed_today', run_date, …zeroed counters }`, which both workflows treat
      as a green no-op; a genuine overlap is still `429`.
- [x] **A second scheduled attempt** at 10:00 UTC as a safety net for a run GitHub dropped
      (#781). `.github/workflows/billing-run.yml` carries both `0 6 * * *` and `0 10 * * *`;
      the job body is unchanged, so the second attempt hits the item above and is reported
      as a green no-op on every day the first one completed. `POST /billing/cleanup` runs
      twice a day as a result, which is idempotent. `recurring-booking-run.yml`
      deliberately keeps its single 03:00 schedule (#781 §3): a dropped booking night is
      recovered by the next one, because the run re-projects the rolling window from *now*.
      Still to do before the first real gym: confirm on a live day that the 10:00 run is
      green and charges nobody, and that a manually skipped 06:00 run is charged at 10:00.
- [x] **A freshness alert** when no run has completed in 26 hours (#782, #872) — the only
      signal that covers "nothing reached the API at all", which no red workflow can report
      because there is no run. `GET /health/runs` (unauthenticated, outside `/billing/`)
      answers `{ billing, recurring_bookings }` with `{ last_completed_at, age_hours, stale }`
      each (threshold `RUN_FRESHNESS_THRESHOLD_HOURS`, default 26). Configured by hand in
      Grafana Cloud on 2026-10-06 (stack `maroonyogurt3482`, folder **Gymdesk**, group
      `run-freshness`, every 5 min): two alert rules that read
      `https://admin.vdicube.com/api/health/runs` (the admin relay of the API's
      `/health/runs`, #1166) through the **Infinity** data source —
      *nightly billing run is stale* (`severity=critical`) and *recurring bookings run is
      stale* (`severity=warning`) — each firing after 10 min of `stale: true`, with **No data
      and Error → Alerting** so an unreachable endpoint fires too, routed by the default
      policy to the `gymdesk-dev` contact point (email to Xavier and Oscar). Proved on
      2026-10-06 with a temporary inverted copy that fired and resolved within two
      evaluations. Full setup in `docs/payments.md` → Observability today. **On 2026-12-27
      neither `dev` rule was in Grafana any more; only the `pro` pair was created that day (#3901).**
- [x] **Prove the freshness alert's email arrives**: *Test* on the `gymdesk-dev` contact
      point delivered `[FIRING:1] TestAlert Grafana` from
      `grafana@maroonyogurt3482.grafana.net` on 2026-10-06 18:17 UTC (received by Xavier).
- [x] **A production contact point** for the freshness alerts: `pro` uses the same stack and the
      same `gymdesk-dev` contact point, proved above (#3901).
- [x] **Route the freshness alerts through the admin app before the API goes private**
      (#1166, ahead of #1087): both rules (`gymdesk-billing-run-stale`,
      `gymdesk-recurring-bookings-run-stale`) were repointed from `api.vdicube.com/health/runs`
      to `https://admin.vdicube.com/api/health/runs` on 2026-10-06, after the relay was live on
      dev and 10/10 queries from Grafana Cloud succeeded, so closing the API host no longer
      fires them. A production stack points its rules at the production admin host the same way.
      The Synthetic Monitoring check `gymdesk-run-freshness-dev` was missed by that repoint
      and was repointed the same way on 2026-10-09; a production stack's check needs the
      production admin host too.
- [x] **Decide the `/billing/` GitHub Actions IP allowlist** (#783): removed, not
      automated — replaced by a per-route limiter on the internal run routes. The
      allowlist never ran (no nginx on corback), so nothing needs undoing on a server; what is
      still owed before launch is generating fresh values for both internal secrets in the
      `production` environment (§1).
- [ ] **A `production` GitHub environment** for the scheduled and deploy workflows (#784).
      The workflows are parametrised; the environment itself and the one-line switch are
      the owner steps in §1.
- [ ] **Bounded automatic retry, then pause** on a rejected recurring charge (#785; six retries since #4906, `docs/payments.md` B6). See
      the `#640` follow-up item in §5.
- [ ] **The runs go through the admin app now, so three things are owed on each
      environment** (#1086). `.github/workflows/billing-run.yml` and
      `recurring-booking-run.yml` call `$API_BASE_URL/<path>` unchanged; what moved is that
      `API_BASE_URL` is the **admin app's relay prefix** —
      `https://admin.vdicube.com/api/internal` on `dev`,
      `https://fitness.cordel.tech/api/internal` on `pro` — and the relay
      (`apps/admin/src/app/api/internal/[...path]/route.ts`) forwards each POST to the API
      at `CORDEL_FITNESS_API_URL`, handing back its status and body byte for byte. Both
      GitHub variables were already set to those values on 2026-10-05, so **the scheduled
      runs fail on both environments until the admin app carrying that route is deployed**.
      1. Deploy the admin app, then dispatch `billing-run.yml` against `dev` and confirm
         the counters come back as before, that a wrong `X-Internal-Secret` is still a
         `401` (relayed, not invented) and that a path outside the allowlist — e.g.
         `https://admin.vdicube.com/api/internal/gyms` — is a `404` from the relay.
      2. **Set the GitHub variable `INTERNAL_RUN_RELAY_HOPS=1`** (then redeploy the API;
         `deploy.yml` forwards it since #1177, and a value set by hand on the unit is wiped
         by the next deploy) if a reverse proxy sits between the
         admin container and the API (i.e. the admin app reaches it through Traefik rather
         than at an internal address). The internal-run budget is keyed per client address
         and only a failed secret spends it (#783), so keyed on the relay instead, ten wrong
         guesses from anywhere answer the nightly run `429` for the rest of the window.
         Check it by sending one wrong-secret POST through the relay and reading which
         address the API's log attributes it to. Leave it unset where the relay talks to
         the API directly — the default (0) is then already right.
      3. Check Traefik's own idle/response timeout on the **admin** host against
         `/recurring-bookings/run`'s 600 s budget. The relay itself waits 660 s
         (`INTERNAL_RUN_RELAY_TIMEOUT_MS`), so `curl --max-time 600` is meant to be the
         first to give up; a shorter timeout at the edge would report a run the API
         completed as a failure, and #780's guard would then refuse the retry as
         `already_completed_today`.
      With this done the API no longer has to be reachable from GitHub's runners — the last
      of the three inbound paths (#1083 Monei, #1085 Clerk, #1086 these runs). Whether it
      is then actually closed is the open question in #1087.
- [ ] **A new secret and a new schedule for the 2-hour training reminder** (#1113 §2).
      `POST /booking-reminders/run` is fired by `.github/workflows/booking-reminder-run.yml`
      every 15 minutes — the only scheduled run that is not nightly, because a reminder two
      hours before a 07:00 class has to be raised at 05:00. Three owner steps, in this
      order, and until the first one is done **no member is ever reminded** and nothing else
      notices (the route answers `401`, the workflow goes red, and the alert is simply
      absent from the Members App):
      1. Make sure `INTERNAL_JOBS_SECRET` (`openssl rand -hex 32`) is set as a GitHub
         **secret** in each environment and redeploy the API: `deploy.yml` forwards it into
         the unit and refuses to deploy while it is empty. It is the same secret every other
         internal job takes.
      2. Nothing else to configure — the workflow reads the same `API_BASE_URL` variable the
         other two do, and `/booking-reminders/run` is already on the relay's allowlist
         (#1086). It follows that this run is red on both environments until the admin app
         carrying that relay is deployed, exactly as the item above says.
      3. Watch the first day. Expect most passes to answer `candidates=0` (most
         quarter-hours have no class about to start) — that is the ordinary outcome, not a
         failure. A `capped` warning means a pass hit `BOOKING_REMINDER_MAX_PER_RUN` (500)
         and the next one will finish the backlog; it only needs attention if it recurs.
      Note the cost: 96 scheduled runs a day on this repository's Actions minutes. The
      cadence is one line in that workflow and nothing else depends on it, so it can be
      relaxed (every 30 minutes still reminds every member, a little later) without touching
      the API — the run asks for events starting *within* two hours precisely so that a
      later pass sends the reminder closer to the class rather than dropping it.

## 5. Payments (Monei / PCI)

Settled in `docs/decisions.md` (§8 payment page / SAQ A, §15 the scheduler, §16 no member
notification, §17 minor units) — listed here so they are not missed. The four PCI/Monei
account items below have no ticket: they are account and attestation work, not code.

**Before working through this section, read `docs/payments.md`** — it documents both
processes end to end and carries the **manual test runbook** (§C) that exercises them
against Monei test keys. Most items here are "confirm X against the live account", and the
runbook is how.

- [ ] **Pay with the saved card (#4124)**, on dev with MONEI test cards and again on the live account: a
      member with a stored card pays a pending purchase with *Use this card* (the payment succeeds on
      the same MONEI payment the hosted page would have used), and a card that requires 3-D Secure
      comes back with a challenge and completes on return. Both rest on
      `MoneiProvider.confirmWithSavedMethod()`, which only the stubbed tests exercise so far.
- [ ] Live `MONEI_API_KEY`, `MONEI_WEBHOOK_SECRET` and `MONEI_ACCOUNT_ID`; webhook endpoint
      registered on the live Monei account, subscribed to **charge** events — and since
      #1083 that endpoint is the **payment app's** relay, `https://pay-fitness.cordel.tech/webhooks/payment`,
      not the API's own route. `PAYMENT_ENV`, `PAYMENT_PAGE_URL`, `PAYMENT_OK_URL`,
      `PAYMENT_KO_URL` and `PAYMENT_NOTIFICATION_URL` set for the live hosts — see the env
      table in `docs/payments.md` § Provider layer for the full list and what reads each.
      The two return URLs carry **no locale** (#1081), as above.
- [ ] **#1081 — confirm the localized payment return on a real deployment.** The redirect
      itself is next-intl's and was exercised in isolation (cookie first, then
      `Accept-Language`, then `en`, query string preserved); what needs a deployed
      environment and a hosted-payment return is: (a) a real return from the payment page,
      3DS included, so the `NEXT_LOCALE` cookie is confirmed to reach that cross-site
      top-level navigation; (b) the `purpose=card_update` return still polling after the
      redirect; (c) a signed-out return being sent to sign-in and brought back to the right
      localized page. Both pages are deliberately not public — each polls an authenticated
      route.
- [ ] **#2087 — confirm the payment read-back against the live account.** With the live
      key (and `MONEI_ACCOUNT_ID` for a Connect partner key), `GET /v1/payments/{id}` must
      answer for a merchant payment, or every hosted-page confirmation answers `502` and
      payments fall back to the webhook alone. Also confirm, on a 3DS payment, that the
      redirect to `PAYMENT_OK_URL` carries the payment `id` in its query (the Members App's
      return page confirms with it; with no `id` it only polls, as before). Runbook step 5b.
- [ ] **corfront env from GitHub — the variables each corfront deploy now requires, per
      environment.** `deploy-admin.yml` / `deploy-member.yml` need the variable
      `CORDEL_FITNESS_API_URL` (the API's address as corfront reaches it) and the secret
      `CLERK_SECRET_KEY`; optional variables `INTERNAL_RUN_RELAY_TIMEOUT_MS`, `TENANT`, `TZ`
      (admin) and `MOBILE_APP_ASSOCIATIONS`, `TZ` (members). The first deploy prints the API
      address the unit held, and stops, naming the keys, if the unit carries an `Environment=`
      the workflow does not manage — add that key to GitHub and to the workflow, never back
      to the unit. Tell Oscar the environment of `fitness-admin`, `fitness-members` and
      `fitness-pay` is written by CI, in `~/.config/<unit>/runtime.env`.
- [ ] **#1083 — the webhook relay's own two settings, on each environment.** Neither is a
      repo change; both are wrong by default on pro.
  - [ ] Set the GitHub **variable** `CORDEL_FITNESS_API_URL` (the one the admin and member
        deploys read too) in each environment to the API's address as corfront
        reaches it (**no trailing slash**), then run `deploy-payment.yml`: it writes it into
        the `fitness-pay` unit and refuses to deploy while it is empty. Never edit the
        unit by hand — the next deploy rewrites its environment. The deploy probes the
        relay afterwards (the same `GET` Monei's dashboard preflights with), so a wrong address
        fails it rather than losing confirmations quietly.
  - [ ] Set the GitHub variable **`PAYMENT_WEBHOOK_RELAY_HOPS=1`** (then redeploy the API;
        `deploy.yml` forwards it since #1177 — a value set by hand on the `fitness-api` unit
        is wiped by the next deploy) once
        `PAYMENT_NOTIFICATION_URL` points at the relay. It defaults to `0`, which keys the
        webhook's 60/min budget on the relay instead of the paying member — every gym's
        confirmations would then share one bucket. Do **not** raise `TRUST_PROXY_HOPS`
        instead: that trusts one more caller-supplied `X-Forwarded-For` entry on every route
        (`docs/payments.md` §A5, `decisions.md` #19).
  - [ ] Deploy the payment app **before** the next API deploy of each environment:
        `PAYMENT_NOTIFICATION_URL` already holds the pay-host URL in the GitHub `dev` and
        `pro` environments, and it reaches the API on its next `deploy.yml` run — so an API
        deployed ahead of the relay would hand Monei a URL that 404s.
- [ ] **Monei AoC** (Attestation of Compliance) obtained — SAQ A eligibility is void
      without it.
- [x] **Payment page script integrity** — `monei.js` cannot carry an SRI hash, so a daily
      check and the page's Content-Security-Policy stand in for it
      (`apps/payment/SCRIPT-INVENTORY.md`). A failed *Payment page script check* run needs a
      person the same day.
- [ ] Dedicated VPS for `fitness-pay` — recommended, currently an accepted risk; required
      before any formal QSA assessment.
- [ ] **Retry Payment runs the provider charge inside the HTTP request** (#640): one click
      fires up to two `executeRecurring` calls sequentially, so a slow or unreachable
      provider holds the admin's request open for as long as both calls take. Acceptable
      against Monei's test endpoint; before the first real gym, either bound it with a
      provider-side timeout or move the retry onto the same background path as the nightly
      run.
- [ ] **Verify the nightly run's settled-charge path against the real provider** (#635
      stage 3): until that ticket, `POST /billing/run` read `insertId` off `rows`, so
      every charge the provider actually settled threw on the next INSERT, was caught as
      a "provider error", rolled back, and left `next_billing_date` where it was — which
      would have re-charged the same period the following night. No environment has a
      configured provider yet, so the fix is covered only by a stubbed-provider test.
      The same stub hid a second defect for as long: the run and the staff Retry passed
      the euro amount (`29.99`) to `executeRecurring()` where the customer checkout passes
      cents (`2999`), so a real renewal would have charged twenty-nine cents. Both MIT
      callers now convert through `toMinorUnits()` (`payments/money.ts`), asserted by
      stubbed-provider tests. Run one real charge end to end in staging and confirm the
      **amount Monei settled**, the `billing_events` row, its `payment_requests` row and
      the advanced `next_billing_date` before the first live gym.
- [ ] **Confirm zero-amount card verification against the live Monei account** (#788):
      replacing a stored card sends `amount: 0` + `transactionType: 'VERIF'` +
      `generatePaymentToken: true`, which is MONEI's documented tokenisation — but some
      acquirers answer a zero-amount verification with a small authorisation they then
      void, and no environment has a configured provider yet, so the flow is covered only
      by a stubbed-provider test. Run one replacement end to end in staging and confirm:
      the member is **not** charged (or is charged a voided authorisation that clears), the
      `completed` webhook carries `paymentToken`/`sequenceId`, `payment_methods` holds the
      new pair, and no `billing_events` row was written. If the acquirer requires a real
      authorisation, decide then whether the flow voids it (a new provider method) or the
      amount becomes configuration — it is deliberately neither today.
- [x] **The nightly billing run auto-retries once, then pauses** (#640 → #785): the
      retry-once-then-pause rule from #640 Q3 now applies to the unattended run too.
      A first rejection bumps `user_memberships.failed_attempts` and is retried on the
      **next run day** (`next_billing_date` does not move); the second consecutive
      rejection of the same cycle pauses the assignment through `recordStatusChange`
      (`active → paused`, `source = 'system'`), which drops it out of the run's
      `WHERE status = 'active'`. A provider exception and a missing stored card do not
      count (`domain/billingDunning.ts`). **Still open before production:** the member
      is *not* notified (#785 was decided as an internal process — the staff see it via
      the paused status and #779), and reactivation is explicit, so someone has to work
      the paused list. Confirm both are acceptable operationally, and watch the first
      month's `paused` counter in the Billing Run workflow log for a rule that pauses
      more members than expected.
- [ ] **Confirm the receipt numbering the nightly run now allocates** (#787). The run
      issues a *factura simplificada* number for every charge it settles, so from the
      first live night the gym's `receipt_sequences` advances unattended rather than only
      when a staff member clicks. Before the first real gym: agree with the gym that
      every recurring charge should carry a numbered receipt (it is a fiscal document
      series, and a number allocated is a number that must stay accounted for), and
      confirm the gym's fiscal identity fields (`legal_name`, `cif`, `fiscal_address`,
      `fiscal_phone`) and its system tax rate are set — the PDF falls back to a 21% IVA
      rate when no `is_system` `tax_rates` row exists. Note the allocation runs *after*
      the charge transaction commits and its failure is logged and swallowed, so a gym
      whose receipts stop appearing is a log to read (`billing/run: receipt number
      allocation failed`), not a red run; the on-demand `POST /payments/:id/receipt`
      issues anything the run missed.
- [ ] **Set `PAYMENT_REQUEST_ABANDONED_HOURS` against Monei's real retry schedule** (#789).
      `POST /billing/cleanup` no longer expires a payment request whose checkout page was
      opened until this window has passed (default 24 h, measured from the token's own
      ten-minute TTL); only a request that was *never* opened still expires with its token.
      The window exists because a terminal webhook can arrive long after the member left the
      Card Input — Monei retries after a transient 5xx on our side — and a row expired in
      the meantime used to be skipped as already-processed, losing a payment that had been
      made. No environment has a configured provider yet, so the default was chosen as a
      generous guess and not measured: before the first live gym, confirm how long Monei
      keeps retrying a `charge.succeeded` and how long its own hosted payment stays
      resolvable, and set the window past both. Erring long costs only a `pending` row
      lingering on the Payments screens; erring short loses money silently. The webhook
      accepting a `completed` payload on an already-`expired` row is the backstop for
      whatever the schedule turns out to be — verify it stays that and not the normal path,
      by watching for `Payment webhook: completing a request cleanup had already expired` in
      the first month's logs.
- [ ] **A gym's Payment Provider is metadata, not yet the adapter selector** (#636):
      `gyms.payment_provider_id` is mandatory and administered from Cordel → Payment
      Providers, but `getPaymentProvider()` still resolves the adapter (and its
      credentials) from `PAYMENT_PROVIDER` / `MONEI_*`. With `monei` the only adapter
      implemented the two can't disagree; before a second one ships, point the charge
      path at the gym's `provider_key` and decide where that provider's credentials
      come from (per-gym env vars, or a secret store — never MySQL, per CLAUDE.md).
- [x] **Review the Membership Fee drift report, then switch
      `billing.date_aware_membership_fee` on** (#635 stage 12) — **superseded by stage 15.**
      The review happened on the #635 thread and its answer was to stop switching it:
      *"remove the billing.date_aware_membership_fee feature flag entirely, as well as the
      stored final_price approach."* Migration 191 deletes both flag rows and the
      `user_memberships.final_price` column, and **Payments → Membership Fee Drift** is
      gone with them. There is no flag left to flip.
- [x] **Migration 186's `down()` deliberately keeps its row** (#635 stage 12) — also
      superseded: migration 191 removes the row together with the code that read it,
      which is exactly the condition 186's comment named.
- [ ] **An exercise video upload is buffered in the API process** (#719 part 2):
      `EXERCISE_VIDEO_MAX_MB` (default 50, clamped at 200) is what bounds that memory,
      and the request body is base64, so peak usage is roughly 1.4× the cap per
      concurrent upload. Size the API container for the value you set, or lower it.
      A presigned PUT straight to R2 is the change that removes this ceiling; it needs
      `@aws-sdk/s3-request-presigner` and CORS on the bucket, and is not in this part.
- [ ] **No sweep exists for orphaned exercise media objects** (#719 parts 1–2): the
      media routes delete the objects they replace, but `PUT /exercises/:id` clears a
      thumbnail/poster reference (when the master or video URL is repointed) without
      deleting the object, and a hard-deleted gym leaves its whole folder behind. Write
      a sweep, or accept the orphans and budget the storage.
- [x] **`POST /storage/uploads/exercise-image` retired** (#1714 stage 2): removed with its router; nothing to do at deploy time.
## 6. Mobile app (iOS / Android)

WP1 (push API), WP2 (the Members App's native half), WP3 (the shell, `apps/mobile`) and WP4
(universal links / App Links) are done; nothing has been built on a device or published. Plan and spike findings in `docs/mobile-app.md`,
the manual checks in `docs/mobile-runbook.md`, decision in `docs/decisions.md` #18. Stage 1 is
**one generic app** ("Cordel Fitness", `com.cordel.fitness`); items marked *(stage 2)* only matter
when a gym asks for its own app. Tick items off in the PR that completes them.

### The shell's own configuration (#1074 — each of these is a file or a value, not code)

- [x] **Icon and splash artwork.** Done (#1077): the Cordel logo (orange `#F84D02` tile, white
      glyph) is in both native projects — Android legacy, round and adaptive launcher icons (adaptive
      background `#F84D02`), the Android splash drawables, the iOS 1024 App Icon and the iOS splash
      set — with the sources in `apps/mobile/profiles/cordel-fitness/` (`icon.png` 1024×1024,
      `splash.png` 2732×2732). The dev and pro apps share it. To change it, replace the two sources
      and run `npx @capacitor/assets generate --assetPath profiles/cordel-fitness`, then check the
      adaptive icon keeps the glyph inside Android's 66dp safe zone.
- [x] **The Firebase iOS SDK** is on the `App` target (2026-12-08): `firebase-ios-sdk`,
      product **FirebaseMessaging**, 12.x — 13 cannot resolve beside GoogleSignIn 9
      (`docs/mobile-runbook.md` §2). Simulator build checked. Push still needs the
      `GoogleService-Info.plist` and the APNs key below; until then iOS registers its APNs token,
      which FCM cannot deliver to.
- [ ] **`GoogleService-Info.plist` and `google-services.json`** in
      `apps/mobile/profiles/cordel-fitness/` (both gitignored); `npm run profile:apply` copies
      them into the two projects.
- [ ] **`GOOGLE_SERVICES_JSON_B64`** in the `pro` GitHub environment (the pro Firebase
      project's `google-services.json`, base64) so CI's Android builds carry push; dev has its own.
- [x] **`aps-environment`**: the committed value stays `development` (simulator, debug); the
      `ios-release` job sets `production` before archiving and fails if the exported app carries
      anything else (`docs/mobile-runbook.md` §5d).
- [ ] Run `npm run profile:apply` before any release build, and check
      `git diff apps/mobile/ios apps/mobile/android` names only the identity values.

### Accounts (start early — verification takes days or weeks)

- [ ] **D-U-N-S number** for the company (free; the slowest step). Only Apple needs it now, for
      the organization account below; Google Play does not (see the decision below).
- [ ] **Apple Developer Program**, organization account (99 USD/year). Needed for Sign in with
      Apple, associated domains (universal links), TestFlight and the App Store.
- [x] **Google Play Console**: Xavier's personal (individual) developer account, created in 2014,
      25 USD already paid, identity re-verified on 2026-11-24. **Decision (2026-12-02): it publishes
      both Android apps**, the development one and the production one. There is no organization
      Play account in the plan. The account predates November 2023, so Google's rule that a new
      personal account must run a closed test (12 testers, 14 days) before its first production
      release does not apply; check the current text anyway before the first production upload.
- [ ] **Google Play trader status** (EU Digital Services Act): the account is declared
      *non-trader*. Before the production app is public, decide whether it has to be declared a
      trader (an app through which a business sells its services usually is); a trader's name,
      address, phone and email are shown on the store listing.
- [ ] **Decide which account publishes what, before the first store upload.**
      - **Google Play: decided, the personal account above publishes both apps.**
        `cordel-fitness-dev` (`com.cordel.fitness.dev`) is already on its internal track, and
        `cordel-fitness` (`com.cordel.fitness`) is created there too, with the production profile,
        its own Firebase app and Google OAuth clients. The listing shows the account holder's
        developer name, not the company's. A Google Play package name stays with the first account
        that uses it for ever, so if production must move to an organization account later the
        way is Google Play's **app transfer**, which keeps the package name, the users and the
        reviews; on Android a transfer changes no configuration this repository reads (the Play
        app signing key moves with the app, so `MOBILE_APP_ASSOCIATIONS` and the OAuth clients'
        SHA-1 stay valid; confirm in the transfer's own documentation at the time).
      - **Apple: production lives in the organization account.** A personal account may hold only
        the development app (`com.cordel.fitness.dev`), to verify Sign in with Apple, Associated
        Domains and TestFlight before the organization account exists; its listing shows the
        holder's own name, so it is never the production listing.
      - **Never register `com.cordel.fitness` on a personal Apple account.** An Apple Bundle ID
        belongs to one Team and can only move by deleting the App ID, which is normally not
        possible once the app has been published. Check the portal's current rules before
        relying on this.
      - If the iOS production id ever *is* published from a personal Apple account, the options
        are an App Store app transfer or a new id. A transfer changes the Apple **Team ID** (so
        `MOBILE_APP_ASSOCIATIONS`, Clerk's Apple connection with its Team ID/Key ID/private key,
        the APNs key and the Associated Domains capability are all redone, and Sign in with Apple
        users need Apple's transfer-identifier process or they lose their link). A new id means a
        new `appId` in the profile, `MOBILE_APP_SCHEME`, `MOBILE_DEFAULT_APP_ID`, a new key in
        `FCM_SERVICE_ACCOUNTS` and `MOBILE_APP_ASSOCIATIONS`, new Google OAuth clients and new
        Firebase apps. Nothing in the repository names a Team ID, fingerprint or account: all of
        it is configuration.
- [ ] **Firebase project** for push (FCM delivers to iOS through APNs): upload the APNs key,
      create the Android app, and set the FCM credentials as API environment variables.
- [ ] *(stage 2)* Read the **current text of App Store guideline 4.2.6** (template apps) before
      promising a gym its own app: it may require each gym's app to be submitted from the gym's
      own Apple Developer account (own D-U-N-S and 99 USD/year per gym).

### Sign-in

- [ ] Clerk Production exists (§2) and the Members App is built with its `pk_live_…` key.
- [x] **Put the Production Clerk Frontend API host in the shell's `allowNavigation`**
      (`apps/mobile/profiles/cordel-fitness.json` or `MOBILE_ALLOW_NAVIGATION`). Anything not on
      that list opens in Safari, so a missing host sends the sign-in out of the app. Seen on the
      development instance (`<instance>.clerk.accounts.dev`, simulator run 2026-10-08). Production
      uses `clerk.cordel.tech`, in both the profile and the `pro` variable.
- [ ] Set `NEXT_PUBLIC_GOOGLE_IOS_CLIENT_ID` and `NEXT_PUBLIC_GOOGLE_WEB_CLIENT_ID` as GitHub
      secrets (#1073 — they are build args of `apps/member/Dockerfile`, baked into the bundle, so
      a change needs a rebuild). Until both are set the native Google button is not rendered at
      all and the app signs in with email and password; neither value is a secret, but both have
      to be the **production** project's.
- [ ] Google Cloud project `cordel-fitness-pro`: create the **iOS** OAuth client (Bundle ID
      `com.cordel.fitness`) and the **Android** client (package name + SHA-1 of the debug key
      *and* of the Google Play signing key). The existing web client *Clerk sign-in* stays the
      one Clerk holds: the token's `aud` must be that **web** client. Client IDs are not secrets;
      the web client's secret is only ever pasted into Clerk by a person.
      *(Development: the iOS client `…ddue41qcinsvg7n3cbdk17rvblpjucuq` exists.)*
- [ ] **Sign in with Apple** (App Store guideline 4.8, equivalent privacy-preserving option
      next to Google): Apple connection in Clerk with Services ID, Team ID, Key ID and private key;
      *Sign in with Apple* capability on the app. Needs its own spike first
      (`docs/mobile-app.md` WP3b). The button and entitlement are built behind flags (#1075):
      set GitHub variable `APPLE_SIGN_IN=true` for the Members App build and
      `MOBILE_APPLE_SIGN_IN=true` for the shell, then `profile:apply`; confirm
      `lib/nativeSignIn.ts`'s Clerk exchange on a device and record the result. *Reviewed
      2026-12-08:* the exchange now follows Clerk's own native SDKs (`oauth_token_apple`, a
      transferable identity completed as a sign-up, the session activated and the app sent home,
      a fresh nonce per attempt, the Clerk error shown under the notice) and is unit-tested; what
      remains is the device test once the account exists.
- [x] Decide how a member who hides their email on Apple (private relay address) is linked:
      by the invitation's member id (`POST /me/link`, #1075 stage 1); email is the fallback.
- [ ] Verify a **first-time** Google sign-in by an *invited* member under Clerk's restricted
      mode (the spike only used a user that already existed).
- [ ] Note for testing: Clerk's *Block email subaddresses* is on for Google, so `name+tag@…`
      aliases cannot sign in with Google (they work with email + password).

### Links and push

- [x] `apple-app-site-association` and `assetlinks.json` **served** from the Members App
      (#1076 — two route handlers in `apps/member`, reached by a `next.config.js` rewrite so the
      `200` stays on the canonical path; `application/json`, no redirect; the middleware never
      sees either path). They answer `404` until the variable below is set, which is a domain
      that associates no app.
- [ ] **Set `MOBILE_APP_ASSOCIATIONS`** in the production Members App environment (#1076 — a JSON
      object keyed by app id, `{"com.cordel.fitness":{"apple_team_id":"…","android_sha256_cert_fingerprints":["…"]}}`,
      or that JSON base64-encoded for the quadlet `Environment=` lines). The Android value must
      include **Play App Signing's** fingerprint, not only the upload key's: Play re-signs the
      app, and an installed release verifies against the key it was signed with. Until it is set a
      tapped invitation opens in the browser and completes there — nothing fails.
- [ ] **Enable *Associated Domains*** on the App ID in the Apple Developer portal. The
      entitlement is already committed (`applinks:` the app profile's own `serverUrl` host,
      written by `npm run profile:apply`), but the capability on the App ID is what makes a
      provisioning profile carry it.
- [ ] Check an invitation link opens the app from **Notes** and from **Mail**, on iOS and
      Android, and that the same link still works in a browser with the app not installed. Known
      caveat, not a defect: some in-app browsers (a mail client's own WebView, Gmail on Android)
      do not trigger a universal link at all. A Clerk invitation email always links to Clerk's own
      domain, so its tap opens the browser; `/link` then offers *Open in the app* (set GitHub variable
      `MOBILE_APP_SCHEME` to the profile's custom URL scheme, `com.cordel.fitness`).
- [ ] #4452: change the Clerk *Invitation* template (dev first, then pro; check the pro Clerk plan
      allows customised templates) so a **member** invitation's button is
      `https://<members host>/{locale}/link#{{action_url}}` (locale from the existing `lang`
      conditionals; members are `member_invite` / `gym_signup` in public metadata, staff `gym_invite`
      keeps Clerk's own URL). Run `docs/mobile-runbook.md` rows 11a/11c.
- [ ] #4452: set GitHub variables `MOBILE_APP_STORE_ID` (`6845627368`) and `MOBILE_PLAY_STORE_URL`
      (`https://play.google.com/store/apps/details?id=com.cordel.fitness`) in `dev` and `pro`, and
      confirm the App Store listing answers before relying on Safari's banner.
- [ ] Push: set `FCM_SERVICE_ACCOUNTS` in the production API environment (#1072 — a JSON object
      keyed by app id; set it **base64-encoded** in GitHub, since `deploy.yml` writes the API's
      environment as one `KEY=value` line each into an env file, #1192) and `MOBILE_DEFAULT_APP_ID` if the
      generic app's id is not `com.cordel.fitness`; run migration 221; verify a notification
      reaches a physical iPhone and a physical Android phone. Until the variable is set the API
      sends no push at all and every alert still reaches the Members App — nothing fails.
- [ ] *(stage 2)* Association files list every app, and push credentials are resolved per
      `app_id`, from one variable each (`MOBILE_APP_ASSOCIATIONS`, `FCM_SERVICE_ACCOUNTS`) keyed
      by app id — a second app is a new key in both. The app itself is already a second `apps/mobile/profiles/<id>.json` plus its own
      store plumbing and no code change — rehearse it with `docs/mobile-runbook.md` §6.

### Store submission

- [ ] *(after the Apple account exists)* **TestFlight link on the Mobile builds page.** For an iOS
      build the page should offer *Open in TestFlight* instead of a download (a signed app cannot
      be installed from a downloaded file). Needs the app in App Store Connect and its public
      link; keep it as a per-environment GitHub variable written by CI into the build's sidecar
      as an optional field, and have the page show the button when it is present. The simulator
      builds can stop being published to the page then (they cannot be installed on a phone).
- [ ] *(when a gym asks for betas)* Decide how a gym gets its beta: the store testing channels in
      its own developer account (TestFlight, Play internal/closed testing), or a gym-scoped page
      in the Admin app. See `docs/mobile-app.md`, "What a gym that wants its own app needs to
      know".

- [ ] Privacy policy URL, store listing text, screenshots, age rating, data-safety / privacy
      nutrition labels. *Google Play: done (production review, 2026-12-08). App Store: written in
      `apps/mobile/store/app-store/listing.md` (en/es/ca, review notes, privacy label draft to
      confirm) with the 6.9" screenshots beside it; paste into App Store Connect once the app
      record exists.*
- [x] **The signed-out landing no longer says "Gymdesk"**: it is headed with the deployment's
      brand (`NEXT_PUBLIC_APP_BRAND_NAME`, the browser tab's), so pro reads *Cordel.tech*. The
      store names the app *Cordel Fitness*; if the landing should read that too, change the `pro`
      environment's `APP_BRAND_NAME` (it also renames the browser tabs of both web apps).
- [x] **The landing's *Sign in* button works on an iPhone.** Re-tested on 2026-12-08 in the iOS 27
      simulator against pro, signed out: it opens Clerk's sign-in. The earlier "tap does nothing"
      was the unlinked review account (below), not the button.
- [x] A **demo account** for each store's reviewers (sign-in is by invitation, so a reviewer
      cannot register), both members of the demo gym *cordel.tech gym 01* on pro with no password
      (email code `424242`): `play-review+clerk_test@cordel.tech` (*Google Play Review*) and
      `app-review+clerk_test@cordel.tech` (*Apple App Review*, Standard plan paid in cash, 10
      Personal Training sessions, Wednesday 15:00 bookings, training and nutrition plans, a goal with
      readings). Each Clerk account is linked to its member through the member's account link and
      has cash as default payment method, so no payment-gateway prompt blocks the reviewer. On
      2026-12-08 the Google one was found unlinked: the app showed an empty home and every section
      sent it back there. Keep both linked: an unlinked account signs in and sees nothing.
- [ ] Justify *minimum functionality* (guideline 4.2) in the review notes: native push, native
      sign-in, links that open the app.
- [ ] TestFlight and Google Play internal testing track, then a physical-device pass on each
      platform (the simulator is not enough for push or for Sign in with Apple).
- [ ] CI that builds the iOS app on a macOS runner (the build needs the current Xcode, which may
      require a newer macOS than a developer's Mac). *Partly done (#1077):* `mobile-build.yml`
      builds an **ad-hoc signed simulator** app and an Android debug APK. The **signed** iOS build
      and TestFlight upload exist too (`ios-release`, 2026-12-08, `docs/mobile-runbook.md` §5d) and
      skip cleanly until the `pro` environment has `APPLE_TEAM_ID` and the three
      `APP_STORE_CONNECT_API_*` secrets. The signed Android **release**
      job exists (`android-release`, #1077, `docs/mobile-runbook.md` §5c); it still needs the
      upload key and its secrets per environment.
- [ ] **Android upload key** generated and kept in the password manager, its five
      `ANDROID_UPLOAD_*` secrets set in the `pro` environment (and `dev` to rehearse), and
      **Play App Signing** enabled on the first, manual upload in the Play Console (§5c).
- [ ] **`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`** (a service account with release rights in the Play
      Console) so `android-release` uploads to the internal track; switch
      `GOOGLE_PLAY_RELEASE_STATUS` to `completed` once the app has been published once.
- [ ] Register **Play App Signing's** SHA-1 in the Android OAuth client and its SHA-256 in
      `MOBILE_APP_ASSOCIATIONS` — not the upload key's.
- [ ] Web releases reach the app without a store review, native changes do not: agree who
      releases what, and keep an error screen with retry for when the web is down.
- [ ] **Self-hosted deploy runners for PRO (#2046 follow-up).** DEV deploys from runners on the VPSs (decision #22). For PRO: separate runners on the PRO hosts labelled `pro`, a `pro` GitHub environment with required approvers and deployments limited to `main`, and `infra/runner/install-runner.sh` run through a non-SSH path (cloud console / instance setup). Then close port 22 to the owner's IP, as on DEV, and confirm `deploy*.yml` dispatched with `environment: pro` get picked up.
- [ ] **PRO job filter.** On each PRO host (`corback01`, `corfront01`), as `podman`, with no job running, run `infra/runner/install-job-filter.sh` from a copy of `infra/runner/` on `main` (non-SSH path, as the runner itself). It restarts the runner. Then dispatch `runner-smoke.yml` from `main` with `environment: pro` for each host: its log must say *Allowed by the PRO job filter*. Repeat on both hosts whenever `pro-job-filter.sh` changes; a new workflow that uses a PRO runner is refused until then.
- [ ] **Monei refunds (#2480).** Confirm `POST /v1/payments/{id}/refund` against the live account (full and partial, the `refundReason` value, whether a refund webhook arrives), and decide how a refund left `pending` by an unreachable provider is reconciled (today it stays pending and keeps its amount reserved until handled by hand).

## 7. Only for a database that already holds data

These items are about the order or the maintenance window of a migration, a backfill, a
settle run, or a one-time sweep of rows or bucket objects that already exist. `pro` ran
migrations 1–551 on an empty database and an empty bucket, so an item about a migration up
to 551 applies to `dev` only. An item about a later migration applies to `pro` too, now that
it holds a gym's data.

- [ ] **#3952: check the database's own time zone on each environment that already holds data.** `SELECT @@global.time_zone, @@system_time_zone;` If it is UTC (OCI HeatWave's default) nothing was ever shifted and nothing is to do. If it is not, `billing_events` / `payment_requests` rows created before the #3952 deploy by a path relying on the column default hold the server's local time, and their `expires_at` is off by the same offset: list the open checkouts (`SELECT id, created_at, expires_at FROM billing_events WHERE expires_at IS NOT NULL AND cancelled_at IS NULL`) and decide a targeted repair in its own ticket; never shift every row.
- [ ] **After deploying #4206 stage 3 (migration 558), run `npm run merchandise:grant-plans` on each environment that already holds data** (from the VPS, as the compiled `node dist/scripts/grant-plan-merchandise.js`): first with no flag (a dry run listing the grants each Active Product Set would get), then with `--execute`. It gives the plans already running their Merchandise delivery grants (Pending, no history); repeatable, a second run grants nothing.
- [ ] **After deploying #3917 stage 2, run `npm run themes:migrate-asset-keys` on each environment** (from the VPS, as the compiled `node dist/scripts/migrate-theme-asset-keys.js`): first with no flag (a dry run that lists each move), then with `--execute`. It moves every stored theme asset (logo, logo symbol, Home Image, Members App backgrounds) to `themes/<theme_id>-<theme_slug>/…`: copy, re-point the row, then delete the old object. It is safe to run again, and until it runs the existing assets keep rendering from their stored keys. Before it, `SELECT COUNT(*) FROM themes WHERE slug IS NULL;` should be 0 (a Theme with no slug is skipped).
- [ ] **After deploying #4830, run `npm run billing-documents:migrate-keys` on each environment** (from the VPS, as the compiled `node dist/scripts/migrate-billing-document-keys.js`): first with no flag (a dry run), then with `--execute`. It renames the invoice and receipt PDFs to their document number and moves the Refund Receipts from `refund_receipts/` into `receipts/`. Every PDF stays readable before, during and after it, and it is safe to run again. Read the `FAILED`, `AMBIGUOUS` and `REMAINS` lines: those PDFs were left where they are.
- [x] **Move the photos stored under an earlier address format (#4782, #4842): nothing to run.** Every API deploy does it after the health check (`deploy.yml` runs `migrate-person-photo-keys.js --execute --no-keys` in the new container), on `dev` and on `pro`. Members go to `<id>-<initials>-<uuid>`, Staff to `<id>-<random token>`: copy, compare the copy with the original, re-point the row, then delete the old object. Until a photo moves it keeps rendering from its old address, and the next deploy retries one that failed. A *Photo migration incomplete* warning on the run names by id the photos it could not move and counts the old files it could not delete. Orphans (objects no row points at, those files included) are only counted there: to read the list, run `npm run photos:migrate-keys` (a dry run) from the VPS as the compiled script, and read it before adding `--execute --delete-orphans`; never use that flag on a bucket another environment shares.
- [ ] **After deploying #2125 M6b-51c-4 (migration 453), run `npm run plan-assignments:settle -- --execute` once on each environment** (from the VPS, as the compiled script). The migration fills every assignment anchor's `assignment_*` lifecycle columns, but an assignment changed by the previous release between the migration and the new code going live keeps stale values; the settle run repairs them (`repairAnchorLifecycles()`), and `plan-assignments:validate` must then report no `assignment_lifecycle_mismatch` before the stage that makes those columns the source.
- [ ] **Before deploying #2125 M6b-51d-7b, run `npm run plan-assignments:settle -- --execute` (the step above) on the release before it, on each environment.** From 51d-7b the anchor snapshot is the only record of an assignment's lifecycle and that release no longer carries the repair from `user_memberships`, so an anchor left out of step by a deploy gap is fixed only by running the step first. `plan-assignments:validate` no longer reports lifecycle drift (its lifecycle checks are retired).
- [ ] **#2125 M6b-51d-7c-1 (migration 457) drops `payment_requests_user_membership_id_foreign` and stops writing `user_memberships`.** Deploy the migration with the API (the new code creates assignments with no legacy row, which the old key would refuse); rolling back past it needs migration 457's `down`, which refuses once a payment request names an assignment created by the new code.
- [ ] **#2125 M7b (migration 460) adds a CHECK on `plan_snapshots.assignment_status`.** It rebuilds `plan_snapshots` (ALGORITHM=COPY), blocking its writes for the copy; deploy it in a quiet window. It refuses while a row holds a value outside the ten assignment statuses: `SELECT id, assignment_status FROM plan_snapshots WHERE assignment_status IS NOT NULL AND assignment_status NOT IN ('in_cart','pending_payment','active','to_be_canceled','paused','active_cancel_at_period_end','to_be_reactivated','cancelled','expired','superseded');` should return nothing.
- [ ] **#2125 N1 (migration 461) changes every Membership Plan assignment id to its anchor plan snapshot id and drops `plan_assignment_ids`.** It deletes the `user_membership` audit rows of assignments no snapshot names and re-keys `payment_requests.user_membership_id`; an assignment id a person bookmarked or an old Admin URL then names nothing or another assignment. Acceptable only because production has no data yet (Oscar, 2026-11-22). Run `npm run plan-assignments:validate` before the migration; it refuses while an assignment id has no single anchor.
- [ ] **#4881 stage 4 (migrations 614 and 615) renames the stored Initial Payment line keys and drops `product_sets.membership_plan_id` and `ends_at`.** Deploy the migrations with the API (the previous API reads and writes the columns, and reads the old keys). No backfill: both values are on the plan snapshots. Deploy outside the nightly billing run.
- [ ] **#4471 stage 1 (migration 572) drops `product_set_plan_snapshots.projects_assignment`.** Deploy the migration with the API (the previous API reads and writes the flag). No backfill: a set's assignments are read off the plan snapshots it links.
- [ ] **#2125 N3b (migration 471) drops `product_sets.plan_assignment_id` for a `projects_assignment` flag on `product_set_plan_snapshots`.** Deploy the migration with the API (the old API writes the dropped column). It refuses, listing them, while a set linked to an assignment links no plan snapshot of it; correct or discard those sets first, then run `npm run plan-assignments:validate`.
- [ ] **#2125 N3a (migration 464) drops `payment_requests.user_membership_id` and renames `plan_assignment_id` to `anchor_plan_snapshot_id`.** Deploy the migration with the API (the old API writes the dropped column). A request whose `user_membership_id` named no anchor loses that link; run `npm run plan-assignments:validate` afterwards.
- [ ] **#2125 M7a (migration 459) drops `plan_allowance_renewals.user_membership_session_id`.** Before deploying, `SELECT COUNT(*) FROM plan_allowance_renewals WHERE plan_session_snapshot_id IS NULL;` should be 0: those renewals (left by migration 354 with no plan snapshot line) grant nothing, and the migration refuses while one exists. Delete them by hand once confirmed, then re-run.
- [ ] **#2125 M6b-51d-7c-2 (migration 458) drops `user_memberships`, one-way.** Deploy it only in a release **after** the one carrying migration 457 is live (the pre-457 API still writes the table and would 500 once it is gone). Take a database backup before deploying it. The migration refuses (and drops nothing) while a payment request names an assignment no plan snapshot names; if it refuses, inspect the listed ids before retrying.
- [ ] **Schedule migration 168 in a maintenance window** (#647). Adding the
      `professional_service_id` foreign key to `calendar_events` is not an INPLACE
      ALTER while `foreign_key_checks` is on, so MySQL rebuilds the table with
      ALGORITHM=COPY and blocks concurrent DML for the duration. Harmless on the
      dev/CI datasets it has been run against; on a large production
      `calendar_events` it is the one statement in the file worth timing first.
- [ ] **Run migration 170 in the same maintenance window as 168** (#647 stage 4).
      `ALTER TABLE member_notifications ADD CONSTRAINT chk_member_notifications_type`
      accepts neither ALGORITHM=INPLACE nor LOCK=NONE (errno 1845 then 1846, verified
      on MySQL 8.4): MySQL rebuilds the table with ALGORITHM=COPY under LOCK=SHARED,
      so reads continue but every write to this append-only log blocks until it
      finishes, and it needs free disk of roughly the table plus its indexes. Because
      `sendNotification()` is fire-and-forget, a blocked insert does not fail the
      member's request — it holds one of the API pool's ten connections until the
      ALTER completes, so a long rebuild can stall unrelated endpoints. The new value
      list is a strict superset of the old one, so it cannot fail on data; time it
      against a copy of the table first. (The statement is guarded, so re-running
      migrations after it lands is a no-op rather than a second rebuild.)
- [ ] **Run migration 216 in the same maintenance window as 170** (#979). It is
      the same `chk_member_notifications_type` swap, one value wider
      (`event_reactivated`), so it costs exactly one more ALGORITHM=COPY rebuild
      of `member_notifications` with the same consequences: reads continue,
      every write to the log blocks, and a blocked fire-and-forget insert holds
      one of the API pool's ten connections rather than failing a member's
      request. The new list is a strict superset of the old one, so it cannot
      fail on data. If 170 has not run in production yet, the two are back to
      back on the same table and belong in one window; the statement is guarded
      on the live clause, so re-running migrations after it lands is a no-op
      rather than a second rebuild. Its `down` deletes the
      `event_reactivated` rows (in batches — there is no index on `type`) before
      narrowing the constraint, so stop the API, or at least any reactivation,
      before rolling back: a row inserted between the DELETE and the ADD fails
      the ADD with errno 3819.
- [ ] **Run migration 217 in the same maintenance window as 170 and 216** (#980
      stage 2). The third `chk_member_notifications_type` swap, two values wider
      (`waitlist_closed`, `waitlist_removed`), so it costs one more
      ALGORITHM=COPY rebuild of `member_notifications` with exactly the
      consequences listed above. The new list is a strict superset of 216's, so
      it cannot fail on data, and the statement is guarded on the live clause,
      so re-running migrations after it lands is a no-op. If 170 and 216 have
      not run in production yet, all three are back to back on the same table
      and belong in **one** window — they are three rebuilds of one table, not
      three independent changes. Its `down` deletes the rows of both types (in
      batches, per type — there is still no index on `type`) before narrowing
      the constraint, so stop the API, or at least any waitlist edit, before
      rolling back.
- [ ] **Run migration 226 in that same window** (#1113 §2). The fourth
      `chk_member_notifications_type` swap, one value wider
      (`booking_reminder_2h`), so it costs one more ALGORITHM=COPY rebuild of
      `member_notifications` with exactly the consequences listed above, and if
      170, 216 and 217 are still unapplied all four belong in **one** window —
      four rebuilds of one table, not four independent changes. It also creates the two
      indexes the reminder run needs — `mn_reminder_dedupe_idx (gym_id, type,
      entity_type, entity_id, member_id)` on `member_notifications` for its
      duplicate-prevention lookup, and `ce_status_starts_idx (status, starts_at)`
      on `calendar_events` for its candidate scan, which is cross-gym and so can
      use none of that table's `gym_id`-leading indexes. Both are `CREATE INDEX`
      (INPLACE/LOCK=NONE), so neither adds locking, and they are here only because
      they are one logical change with the CHECK rather than because they share
      its rebuild (they run after it, as separate statements). Note the second one
      touches `calendar_events`: on a large calendar expect the migration to take
      noticeably longer than the CHECK swap alone. The new CHECK list is a strict
      superset of 217's, so it cannot fail on data, and every statement is
      guarded, so re-running migrations after it lands is a no-op. Its `down`
      deletes the type's rows in batches, then drops both indexes, then narrows
      the constraint, so **stop the reminder run** (disable
      `booking-reminder-run.yml`) before rolling back — a row inserted between
      the DELETE and the ADD fails the ADD with errno 3819, and the run inserts
      every 15 minutes.
- [ ] **Migration 219 needs no maintenance window** (#1038). It swaps
      `chk_theme_member_images_slot` to add the `personal_goals` Members App
      image slot, so `ADD CONSTRAINT … CHECK` rebuilds `theme_member_images`
      under ALGORITHM=COPY / LOCK=SHARED exactly as 216 and 217 do to
      `member_notifications` — but this table holds at most one narrow row per
      `(theme, slot)`, tens of rows per gym rather than a log, so the rebuild is
      milliseconds and the absence of a window is a decision rather than an
      omission. The new list is a strict superset of 181's, so revalidation
      cannot fail on existing data, and the statement is guarded on the live
      clause, so re-running migrations after it lands is a no-op. Deploy order
      is already safe: `deploy.yml` runs `knex migrate:latest` before the new
      API image starts, so the CHECK is widened before any code that offers the
      seventh slot goes live (the reverse order would store an object in R2 and
      *then* fail the insert). Its `down` deletes the `personal_goals` rows
      before narrowing the constraint, so stop the API, or at least any
      Members-image upload, before rolling back; the R2 objects survive under
      their keys either way, as a removed slot's always has (#725).
- [ ] **Migration 235 needs no maintenance window** (#1158). The same CHECK
      swap as 219, one slot further: it adds `next_bookings`, the dashboard's
      My Next Bookings card, to `chk_theme_member_images_slot`, with the same
      cost (a millisecond `theme_member_images` rebuild), the same guard on the
      live clause and the same deploy-order argument — the CHECK is widened
      before any code that offers the eighth slot goes live. Its `down`
      deletes the `next_bookings` rows first, so the same rollback precaution
      applies; and because `npm run db:migrate:down` is `migrate:rollback`
      (the whole batch), rolling 235 back that way when 234 landed in the same
      deploy also reverts 234's `user_memberships` status CHECK — step one
      migration with `migrate:down` instead.
- [ ] **Migration 236 needs no maintenance window** (#1181). It creates
      `gym_personal_goals` and backfills an `active` row per gym × visible
      Personal Goal (tens of rows per gym) with `INSERT IGNORE`, so a re-run is
      a no-op and no existing table is altered. Deploy order is already safe:
      the readers resolve a missing row as `active`, so the new code is correct
      before and after the backfill lands. Its `down` drops the table, which
      returns every gym to "every visible goal is available" — a gym's
      deactivations are the one thing lost, so export them first if any gym has
      used the feature.
- [ ] **Run migration 203 in a maintenance window** (#896 stage 1). Twelve tables
      gain an `(action, value)` pair, and each one takes a CHECK — which MySQL 8
      applies with ALGORITHM=COPY, exactly as migration 170's does. The file is
      written to cost **one** rebuild per table rather than three: the column is
      added `NOT NULL DEFAULT '<what the existing rows already mean>'` (so the
      backfill is the add, with no separate `UPDATE` and no nullable window), the
      default is then demoted with a metadata-only `ALTER COLUMN … SET DEFAULT`,
      and both CHECKs go in a single `ALTER`. Six of the twelve
      (`user_membership_{session,oneoff,periodical}` and the three
      `user_membership_promotion_*_snapshot`) grow with every assignment and every
      Promotion application, so time those against a copy first; the other six are
      per-gym catalogue tables. Every statement is guarded, so re-running after it
      lands is a no-op. Note that its `down` deliberately **refuses** to drop a
      promotion-side row holding anything other than `waive`: after stage 2 makes
      the pair writable, a rollback-and-re-apply would otherwise re-run the
      one-shot `waive` backfill over configured data.
- [ ] **Run migration 205 in a maintenance window** (#918). `membership_plan_session`
      (per-gym catalogue, small) and `user_membership_session` (grows with every
      assignment) each gain a nullable `frequency VARCHAR(20)` — the add itself is
      INSTANT — plus a `chk_<table>_frequency` CHECK, which MySQL 8 applies with
      ALGORITHM=COPY, exactly as migration 203's does on these same two tables. One
      rebuild per table; time the `user_membership_session` one against a copy
      first, and if 203 has not run in production yet, schedule the two together
      since they rebuild the same tables back to back. Every statement is guarded,
      so re-running after it lands is a no-op. Its `down` deliberately **refuses**
      to drop `user_membership_session.frequency` while any row holds one: that
      column is what a member was *agreed*, and a re-apply would reinstate it empty
      — which reads as a one-time allowance and would under-report every renewing
      one.
- [ ] **Run migration 207 in a maintenance window** (#959). The same six tables
      migration 203 rebuilt: `promotion_{session,oneoff,periodical}` (per-gym
      catalogue, small) and the three `user_membership_promotion_*_snapshot` tables,
      which grow with every Promotion application. Each gains a
      `requirement VARCHAR(20) NOT NULL DEFAULT 'mandatory'` — appended at the end
      of the row, so the add is INSTANT and backfills every existing row in the same
      statement — plus a `chk_<table>_requirement` CHECK, which MySQL 8 applies with
      ALGORITHM=COPY. One rebuild per table, so the cost is the CHECK and nothing
      else; time the three snapshot tables against a copy first, and if 203 has not
      run in production yet, schedule 203 and 207 together since they rebuild the
      same six tables back to back. Every statement is guarded independently, so a
      re-run after a crash resumes rather than skipping the CHECK. Its `down`
      deliberately **refuses** to drop the column — on all six tables, not only the
      snapshots — while any row holds `optional`: unlike 205's nullable column, a
      rollback-and-re-apply here would not leave the value empty but rewrite it as
      `mandatory`, which tells the member the opposite of what was configured.
- [ ] **Backfill the receipts and simplified invoices of historical paid Billing Events** (#3511). Once the private bucket and the fiscal profile are configured, run `npm run billing:backfill-paid-documents` from the VPS as the compiled `node dist/scripts/backfill-paid-event-documents.js`: dry run first (it lists the events), then `-- --execute` (optionally `-- --since YYYY-MM-DD`). Documents are issued today in the current series (with VeriFactu on, each invoice is reported to the AEAT), so decide the cut-off date before running. Repeatable; a second run finds nothing.
- [ ] **Run `npm run reservations:backfill` once after migration 381 is live** (#2605 stage 3). Dry run first, then `-- --execute`, from the VPS as the compiled `node dist/scripts/backfill-service-reservations.js`: it gives every future booking made before the reservation model its held unit, so Admin → Members → Professional Services reads the right `available + booked` split and the event-start pass can consume those bookings. A member whose remaining balance is already fully booked is reported, not reserved. Repeatable; a second run finds nothing.
- [ ] **Run `npm run plan-lines:split` once after #2657 stage 4 is deployed** (#2657 stage 4). Dry run first, then `-- --execute`, from the VPS as the compiled `node dist/scripts/split-committed-plan-lines.js`: it splits every Individual Product line of an Active or Pending Payment plan committed before migration 409 into one line per member (a Session line's renewals and spends follow, so no balance moves; billing is unchanged). A Draft, a Shared line and history are left alone. Repeatable; a second run finds nothing.
- [ ] **Time migration 175's backfill before running it** (#635 stage 2). The DDL is
      cheap — six nullable column adds on `user_memberships` plus three new tables —
      but the file ends with data statements that touch every existing row: one
      `UPDATE … JOIN` over `user_memberships` (with a correlated price-window
      subquery per row), one over `user_membership_services`, and one per
      `user_membership_promotion_*_snapshot` table. They are guarded on `IS NULL`, so
      a re-run is a no-op, and they are safe to run in slices if the dataset is large
      enough for one statement to hold locks too long. The #635 Q3 answer allowed
      hard-deleting existing assigned plans instead; this migration deliberately does
      not, so nothing has to be decided at deploy time — but if a production dataset
      ever makes the backfill impractical, dropping the rows is the sanctioned
      alternative, not skipping the migration.
- [ ] **Decide what happens to gym storage roots created before #668.** The gym root moved
      from `<bucket>/<gym_id>-<gym_name>/` to `<bucket>/gyms/<gym_id>-<gym_name>/`, and the
      ticket explicitly ruled out migrating existing gyms. A gym initialized earlier keeps
      the old prefix stored in `gyms.storage_folder_prefix`, so its objects — and the
      `image_url`s already pointing at them — keep resolving, but the bucket holds two
      shapes at once. Before launch, either copy those objects under `gyms/` and rewrite
      the stored prefix plus the affected `image_url` columns, or accept the split and
      document it. Re-running **Initialize Cloudflare Bucket** does *not* fix it: it
      deliberately reuses the captured prefix rather than recomputing it.
- [ ] **Re-upload the Custom Theme logos that are still MEDIUMBLOBs** (#713). Migration 180 backfills
      nothing: a Customer Theme logo uploaded before #713 keeps being served from `themes.logo_bytes`
      until an admin uploads a replacement, which writes the R2 key and clears the blob. Before launch,
      either re-upload each affected gym's logo through **System → Themes** (list them with
      `SELECT id, gym_id, name FROM themes WHERE gym_id IS NOT NULL AND logo_bytes IS NOT NULL`) or accept
      that the two storage modes coexist. Since #829 a **Base Theme** logo is an object too
      (`cordel/themes/<theme_id>-<name>/logo/logo.<ext>`), so the blobs to re-upload are both kinds now:
      `SELECT id, gym_id, name FROM themes WHERE logo_bytes IS NOT NULL`. Note the rollback is one-way for an R2-backed logo:
      `down()` drops the key and returns those rows to "no logo" (the object survives in the bucket, but
      nothing can reach it), so the header falls back to the gym name rather than rendering a broken image.
- [ ] **Rewrite the media URLs stored before `CLOUDFLARE_R2_PUBLIC_URL` was set.** Theme logos and Members
      App backgrounds store an object key and pick up the public origin on the next read.
      `nutrition_library_items.image_url` and the four `exercises` media columns store a whole URL, so rows
      written before the variable keep the private form until they are rewritten. After the deploy that
      sets the variable, run the script inside the API container on the VPS (the image ships compiled
      scripts, and the database is only reachable from there), dry run first:
      `node dist/scripts/rewrite-storage-urls.js --dry-run`, then without `--dry-run`. It is idempotent and
      keeps every key byte for byte. Until it runs, those images stay broken, but nothing is lost: a
      replaced-media sweep compares objects, not URL strings, so the mixed state never deletes an object
      that is still in use.
- [ ] **Re-run Initialize Bucket for every gym provisioned before the `themes/` folder existed** (#735).
      The gym-level `themes/` marker is written by `initializeGymBucket()`, so a gym whose bucket was
      initialized earlier does not have it until a superadmin re-runs **Cordel → Gyms → Initialize Bucket**
      for it (`SELECT id, name FROM gyms WHERE storage_initialized_at IS NOT NULL AND deleted_at IS NULL`).
      Re-running is idempotent and non-destructive — it rewrites the same zero-byte markers under the
      prefix already captured — and nothing breaks without it: an upload into a Custom Theme's own folder
      creates the missing parents itself. This is so the R2 browser shows the same tree for every gym.
- [ ] **Sweep the obsolete `Branding/` and `Members/` folder markers from every gym bucket** (#826).
      Initialization no longer creates them, but a gym provisioned before #826 still has the five
      zero-byte markers (`Branding/`, `Branding/Logo/`, `Branding/Images/`, `Members/`, and on gyms
      initialized before #735 nothing under `themes/`) — re-running **Initialize Bucket** does not
      remove them, because it only writes. Nothing reads them: the theme logo moved to
      `themes/<theme_id>-<name>/logo/` in #824 and a theme's Members App slots have been under
      `themes/<theme_id>-<name>/members_app/` since #725. Before deleting `Branding/Logo/logo.*` on a
      gym, check no `themes.logo_object_key` still points at it — a row written before #824 keeps
      its legacy key and renders from it until its logo is replaced.
- [ ] **Initialize the folders of Themes that predate #827** (#828). Creating a Custom Theme has written its
      `themes/<theme_id>-<name>/` folder with its `logo/` and `members_app/` leaves only since #827, and a Theme
      renamed since then has its markers under the old name. `⋮ → Initialize bucket` on the Themes page (and on
      Cordel → Base Themes for a Base Theme) writes them for one Theme, idempotently and without touching a
      file or the Theme row. Nothing breaks without it — an upload creates the parents it needs — so this is
      the same "the R2 browser shows the same tree for every Theme" housekeeping as the gym-level item above.
      It does not initialize the gym bucket: a gym with no `storage_folder_prefix` answers 409 and needs
      **Initialize Cloudflare Bucket** on Cordel → Gyms first.
- [ ] **Move every Theme's assets onto the #829 folder names, then delete the old tree** (#829). The three
      theme folders are lowercase now — `themes/`, `logo/`, `members_app/` — and in R2 a case difference is a
      different key, so nothing moved on its own: a logo stored under `Themes/<theme>/Logo/logo.png` and a
      background under `Themes/<theme>/Members/training.png` keep rendering, because the URL is derived from
      the key the row still holds. Two ways to land them on the new names, per Theme: re-upload each asset
      from **Themes** / **Cordel → Base Themes** (the upload writes the new key and best-effort deletes the
      one it replaced), or copy the objects to the new keys in the bucket and rewrite `themes.logo_object_key`
      and `theme_member_images.object_key` to match. List what is still on the old names with
      `SELECT id, gym_id, name, logo_object_key FROM themes WHERE logo_object_key LIKE '%/Themes/%'` and
      `SELECT theme_id, slot, object_key FROM theme_member_images WHERE object_key LIKE '%/Themes/%'`.
      Only then delete the old `Themes/` trees (and the gym-level `Themes/` marker, replaced by `themes/`
      on the next **Initialize Cloudflare Bucket**) — deleting an object a row still points at is what turns
      a working logo into a broken image.
- [ ] **Move the gym media onto the #1035 lowercase folder names, then delete the old trees** (#1035).
      Gym Bucket Initialization writes `nutrition/`, `exercises/`, `exercises/images/`, `exercises/videos/`
      and `themes/` now, and in R2 a case difference is a different key — so, exactly as #829's theme item
      above, nothing moved on its own: an exercise image under `Exercises/Images/…`, a video under
      `Exercises/Videos/…` and a food image under `Nutrition/Images/<uuid>.<ext>` all keep rendering,
      because the URL is derived from the key the row still holds. Two ways to land them on the new names,
      per row: re-upload the asset from the Exercises or Nutrition Library page (the upload writes the new
      key and best-effort deletes the one it replaced — including the `<uuid>` food images, whose key now
      carries the food's id and name), or copy the objects to the new keys in the bucket and rewrite the
      columns to match. Exercise media needs no such step any more: the legacy `Exercises/` objects are removed by the purge item above (#1420). List the foods still on the old names with
      `SELECT id, gym_id, name, image_url FROM nutrition_library_items WHERE image_url LIKE '%/Nutrition/%'`
      (the second also finds the base foods still under `cordel/Nutrition/`). Only then delete the old
      `Nutrition/`, `Nutrition/Images/` and `Exercises/` trees and their markers — deleting an object a row
      still points at is what turns a working image into a broken one. The ticket's §6 is explicit that
      nothing in the application may do this for you.
- [ ] **Sweep the Members image objects of themes that were renamed or deleted** (#725). Remove clears the
      row and deliberately leaves the object (the ticket requires it), and a theme renamed between two
      uploads leaves its old folder behind — the next upload sweeps that one object best-effort, nothing
      sweeps the rest. Neither is reachable from the app, so this is bucket housekeeping, not correctness.
      If a CSP is ever put in front of the member app, its `img-src` needs the R2 endpoint for the same
      reason.
- [ ] **Themes cloned before #1041 keep their empty asset configuration** (#1041). Cloning copies the
      source's logo and backgrounds **from now on**; there is deliberately no backfill, because a clone made
      earlier may since have been given assets of its own and overwriting them is worse than leaving it as it
      is. A gym that wants the source's artwork on such a clone either uploads it on the clone (Themes →
      `⋮ → Edit`) or clones the source again. Nothing is broken meanwhile: an unconfigured slot is `null`,
      which has meant "use the theme background colour" since #725.
      Needs no window and no script. Related housekeeping: a clone whose copy step failed sweeps its own
      destination objects, but if that sweep itself could not run (the log line is
      *"Failed theme clone left an orphaned object in Cloudflare R2"*) the keys it names sit under a
      `themes/<theme_id>-…/` folder whose id no `themes` row carries, so they are safe to delete by hand.
- [ ] **Re-crop exercise images stored before the centre-crop** (#1527, follow-up of #1420). Since
      #1687 an exercise image is centre-cropped to the 1080×1080 square; one uploaded earlier was
      contained with transparent bands, which My Training shows as a grey band. Muscle images
      are re-cropped by the same run (a muscle image stands in for an exercise with none of its
      own). An image uploaded
      on production after go-live is already cropped, so this matters only for objects copied in
      from dev or uploaded by an older build: run the re-crop (`node dist/scripts/recrop-exercise-images.js` from the VPS; its workflow was removed)
      against `pro`, first as the default dry run, then with `--execute`. It runs the deployed image, overwrites masters
      and thumbnails under the same keys, writes no row, and a second run finds nothing. On dev the
      dry run (2026-10-16) found 0 exercises with an image of their own; a pro dispatch before the
      environment exists fails at the first query (`getaddrinfo ENOTFOUND`) and writes nothing.
- [ ] **Exercises cut-over (#1849 E5/E6).** Before migrations 342 (exclusive exercise
      references) and 343 (delete the legacy System rows of `exercises`) run on a database
      that holds real data: take a `mysqldump` of `exercises`, its four junctions
      (`exercise_translations`, `exercise_description_translations`, `exercise_muscles`,
      `exercise_allowed_result_types`), the `base_exercise*` tables and the four referencing
      tables (`workout_template_exercises`, `workout_exercises`, `exercise_logs`,
      `member_standalone_exercises`), run `npm run exercises:audit-base-links` (every check
      OK; `legacy_system_rows_remaining` is informational) and keep the dump until the deploy
      is verified. 342 refuses on a row pointing at a legacy System exercise with no Base link
      or whose two columns disagree; 343 refuses while anything references a legacy System
      exercise or a legacy row differs from its Base twin. Cordel must have deployed the code
      that no longer mirrors before 343 runs.
- [ ] **Foods cut-over (#1849 F5).** Before migrations 333 (exclusive food references) and
      334 (delete the legacy System rows of `nutrition_library_items`) run on a database that
      holds real data: take a `mysqldump` of `nutrition_library_items`, its four
      `nutrition_library_item_*` junctions, the `base_nutrition_library_*` tables and the six
      plan reference tables (`member_nutrition_plan_meal_items`, `member_nutrition_plan_restrictions`,
      `member_nutrition_plan_goals`, `nutrition_plan_template_meal_items`,
      `nutrition_plan_template_restrictions`, `nutrition_plan_template_goals`), run
      `npm run foods:audit-base-links` (every check OK; `legacy_system_rows_remaining` is
      informational) and keep the dump until the deploy is verified. 333 refuses on an
      inconsistent row; 334 refuses while anything references a legacy System food or a legacy
      row differs from its Base twin.
- [ ] **Review the Base Meals migration 528 created (#3841).** Before migration 528 runs in production, list the plan meals it cannot resolve by slug or name (`SELECT id, meal_type, display_name FROM nutrition_plan_template_meals WHERE base_meal_id IS NULL` and the same on `member_nutrition_plan_meals`): each distinct label becomes an **inactive** Base Meal in the platform catalogue (visible and exportable from Cordel, shared by every gym that used the label). Re-point those rows at a seeded Base Meal first if a label is a gym's private wording. After the run, review the `base_meals` rows with `status = 'inactive'` and `created_by = 'System'`.
- [ ] **Nutrition Goals cut-over (#1849 N4).** Before migration 323 (delete the legacy System
      rows of `nutrition_goals`) runs on a database that holds real data: take a `mysqldump` of
      `nutrition_goals`, `nutrition_goal_translations`, `base_nutrition_goals` and
      `base_nutrition_goal_translations` and keep it until the deploy is verified. 323 refuses
      to run if a legacy row has no Base twin or differs from it.
- [ ] **Personal Goals cut-over (#1849 2f).** Before migrations 319 (exclusive goal
      references) and 320 (delete the legacy System rows of `personal_goals`) run on a
      database that holds real data: take a `mysqldump` of `personal_goals`,
      `personal_goal_translations`, `base_personal_goals`, `base_personal_goal_translations`,
      `member_personal_goals` and `gym_personal_goals`, run
      `npm run goals:audit-base-links` (every check OK; `legacy_system_rows_remaining` is
      informational) and keep the dump until the deploy is verified. 319 refuses to run on an
      inconsistent row; 320 refuses while anything references a legacy System goal.
- [ ] Re-point every live website integration at the `{gymId}-{gym-name}` registration
      endpoint (#645) and decide whether to keep accepting the legacy `{gym-slug}` form.
      The fallback exists only so sites configured before #645 keep working; each gym's
      current URL is on **Cordel → Gyms → [Gym] → Website Integration** (#1052), and the health check
      (`{"name":"test","email":""}` → `200`) confirms a site after it is updated.
- [ ] **Migration 222 is migrate-before-deploy and not safely reversible afterwards**
      (#1036). It widens the three `chk_mpgoal_*_by_type` CHECKs to admit `member`, which
      is what lets a member assign a Personal Goal to themselves, so deploying
      `/me/personal-goals` ahead of it makes every member write fail the CHECK (a bare 500
      via the global handler, #966). Rolling it back once that route is serving traffic
      does the same **and** clears the actor type of every goal a member recorded, while
      dropping `end_date` destroys every stamp taken since deploy — `up()` re-adds an empty
      column, so every Past Goal silently reads `—` again. If it has to come out, take the
      route out first.
- [ ] **Migration 225 leaves objects behind if it is ever rolled back** (#1035 stage 2).
      `personal_goals.image_url` is the only record of which object a goal's image is, so
      a `down()` forgets every one of them while the files stay in the bucket — nothing in
      the API deletes an object a row no longer points at. If it has to come out, list
      `<gym prefix>/goals/` and `cordel/goals/` first and sweep them by hand; `up()`
      re-adds an empty column, so every goal silently reads *No image* again.
- [ ] **`goals/` is created for a gym from the next Initialize bucket onwards** (#1035
      stage 2), which is also when the folder appears in the R2 browser for gyms that
      already exist. Nothing depends on the marker — R2 has no directories, so the first
      upload stores its object under the prefix either way — so this is a cosmetic
      backfill: re-run **Cordel → Gyms → [Gym] → Initialize bucket** per gym when the tree
      should read the way `docs/cloudflare_structure.md` draws it. It is idempotent and
      touches no existing object.
- [ ] **The first Promotion expiry sweep will move every past-dated Promotion at once**
      (#900). `POST /promotion-lifecycle/run` is the third step of `billing-run.yml` and
      sets `lifecycle_status = 'expired'` on every `active` Promotion whose `ends_at` has
      passed. Migration 202 deliberately backfills nothing, so on the first night after
      deploy the step's `expired=N` counter is the whole historical backlog rather than
      "yesterday's Promotions" — expect a number, and read it as the migration it is.
      Nothing is charged or re-priced by it (an assignment prices from its own snapshot),
      and the Promotions those gyms were actually using keep running: only a Promotion
      already outside its own window is touched. Two things to check on that first run:
      the counter is plausible for the gym's history, and any Promotion a gym still wants
      is given a new End Date and set back to Active (the sweep expires it again
      otherwise). No new secret is owed — the step reuses `INTERNAL_JOBS_SECRET`.
- [ ] **Time migration 175's backfill** (#636): it sets `gyms.payment_provider_id` for
      every existing gym and then runs `ALTER TABLE gyms MODIFY COLUMN … NOT NULL`
      (an ALGORITHM=COPY rebuild). Cheap on a handful of gyms, but it is the busiest
      table in the schema — run it in the deploy's migration window, not live. The
      column is created with a temporary `DEFAULT` so a gym created by the *old*
      build while the migration runs still lands on the platform default instead of
      a NULL that would abort the `MODIFY`; the default is dropped again at the end.
- [ ] **Migration 175's `down()` is lossy** (#636): dropping the column discards each
      gym's chosen provider, so a rollback-then-reapply puts every gym back on the
      platform default. Harmless while every gym is still on the default (the state
      on every environment today). Once a gym has been moved to another provider,
      capture `SELECT id, payment_provider_id FROM gyms` before rolling back.
- [ ] **Migration 192's `down()` is lossy** (#772): dropping the two columns discards
      every Personal Membership Fee Benefit, which is agreed with a member and cannot
      be reconstructed from the catalogue. Capture
      `SELECT id, personal_fee_benefit_action, personal_fee_benefit_value FROM
      user_memberships WHERE personal_fee_benefit_action <> 'no_benefit'` before
      rolling back. Harmless while no gym has configured one.
- [ ] **Migration 176 must run *after* the API build that stops reading the tables**
      (#635 stage 4): it is the first non-additive migration in the #635 chain — it
      `DROP`s `plan_charge_benefits` and `user_membership_charge_benefits`. Every
      earlier migration in the chain was additive and therefore order-insensitive;
      this one is not. Run the migration before the new build is live and the
      previous build 500s with `ER_NO_SUCH_TABLE` on
      `GET /membership-plans/:id/charge-benefits`, the Assigned Plan detail and the
      Plan Billing Forecast. Deploy the API first (it runs fine against the old
      schema, since it no longer touches either table), then migrate.
- [ ] **Migration 176 drops rows with no archive** (#635 stage 4, Q4's "clean up
      completely these legacy structure"): a Plan's Charge Benefits have no
      one-to-one mapping into the new benefit structure, so nothing was backfilled
      and `down()` recreates both tables empty. Harmless while no environment has
      Charge Benefits configured. If any gym still has rows when this ships, capture
      `SELECT * FROM plan_charge_benefits` and `… FROM user_membership_charge_benefits`
      first — the drop is not recoverable from the migration alone.
- [ ] **Migration 189 must run *after* the API build that stops reading the retired
      billing pairs** (#635 stage 13): it `DROP`s `billing_policies.initial_billing_*`,
      `initial_service_*` and `recurring_service_*`. Run it first and the previous build
      500s with `ER_BAD_FIELD_ERROR` on `GET`/`PUT /membership-plans/:id/billing-policy`,
      on the Plans list (every plan embeds its policy) and on duplicating a plan. Deploy
      the API first — it selects `*` and writes only the surviving
      `recurring_billing_*` + `auto_renew` — then migrate, in that order.
- [ ] **Migration 189 drops configured cadences with no archive** (#635 stage 13): nothing
      bills off the three pairs (the Plans editor was their only reader), so nothing a
      member is charged changes — but a gym that had set a non-default Initial Billing,
      Initial Service or Recurring Service loses those numbers, and `down()` restores the
      columns at their migration-060 defaults (1 month each), not at what they held. If
      any environment has meaningful values when this ships, capture
      `SELECT * FROM billing_policies` first.
- [ ] **Migration 179 must run *after* the API build that stops reading the Promotion
      benefit tables** (#635 stage 5): it `DROP`s `promotion_charge_benefits`,
      `promotion_period_benefits` and `promotion_included_benefits`. Run it first and the
      previous build 500s with `ER_NO_SUCH_TABLE` on the Promotions page's Membership Fee
      Benefit (`GET`/`PUT /promotions/:id/membership-fee-benefit`), on applying a Promotion
      (`computeFinalPrice`) and on the Assigned Plan's promotion list. Deploy the API
      first — it reads only the new `promotion_membership_fee_benefits`, which the same
      migration creates — then migrate, in that order.
- [ ] **Migration 179 keeps only the membership-fee rows** (#635 stage 5): a Promotion's
      Membership Fee Benefit is migrated (from `promotion_period_benefits`, or from a
      pre-#626 `promotion_charge_benefits` row on a membership-fee item when there is no
      other); a Charge Benefit on any *other* Product is dropped with no archive,
      exactly as migration 176 did on the Plan side and for the same reason (no
      one-to-one mapping into the new structure, §18). `down()` restores the Membership
      Fee Benefits into a recreated `promotion_period_benefits` but cannot bring the rest
      back. Harmless while no environment has Promotion Charge Benefits configured (they
      have had no editor since #626). If any gym still has rows when this ships, capture
      `SELECT * FROM promotion_charge_benefits` first. A Promotion that had *both* a
      Membership Fee Benefit and a membership-fee Charge Benefit used to have both
      applied in turn and now keeps only the former, so its assignments re-price on the
      next recompute; the migration logs those promotion ids (`[179] These Promotions
      had both …`) — check the deploy output and re-quote them if any are listed.
- [ ] **Migration 177 must run *after* the API build that stops reading `plan_allowances`**
      (#635 stage 4, part 2): it `DROP`s the table, so the previous build's
      `plan-allowances.ts` booking hook, `GET /membership-plans/:id/allowances`, the
      Assigned Plan detail and the Member membership configuration all 500 with
      `ER_NO_SUCH_TABLE` if it runs first. Deploy the API first (it runs fine against
      the old schema — nothing reads the table any more), then migrate.
- [ ] **Migration 177 drops rows with no archive, and `down()` only restores the shape**
      (#635 stage 4, Q3's "you can hard delete all assigned plans"): `down()` recreates
      `plan_allowances` empty, so rolling the API back to a build that still gates
      bookings on it would read "no plan includes any activity type" and refuse every
      plan-based booking. Roll forward instead; if a real rollback is ever needed,
      capture `SELECT * FROM plan_allowances` before the deploy and reload it.
- [ ] **Migration 184 must run *after* the API build that stops reading
      `membership_plan_benefits`** (#635 stage 10): it `DROP`s the table, whose only
      reader was `GET /me/membership`. Run it first and the previous build 500s with
      `ER_NO_SUCH_TABLE` on the Member app's My Membership page. Deploy the API first
      (it reads the assignment's own snapshot rows instead, which migration 174 already
      created), then migrate — the same ordering as 176, 177 and 179.
- [ ] **Migration 184 drops rows with no archive** (#635 stage 10): `down()` recreates
      `membership_plan_benefits` empty. Nothing in the repo has ever written a row (the
      table has had no editor since migration 006 created it), so this should be a no-op
      everywhere; confirm with `SELECT COUNT(*) FROM membership_plan_benefits` before the
      deploy and capture the rows if any environment turns out to have some.
- [ ] **Migration 197 must run *after* the API build that stops reading
      `space_activity_types`** (#801): it `DROP`s the table, whose only readers were
      `GET`/`PUT /spaces/:id/activity-types` and the assignment copy inside
      `POST /spaces/:id/duplicate`. Run it first and the previous build 500s with
      `ER_NO_SUCH_TABLE` on the Spaces page's expanded card, on every Space save and on
      every Space duplicate — and `deploy.yml` runs `knex migrate:latest` before it
      restarts the API container, so this needs the API deployed on its own first (it
      runs fine against the old schema — nothing reads the table any more), then the
      migration. The same ordering as 176, 177, 179 and 184.
- [ ] **Migration 197 drops rows with no archive, and `down()` only restores the shape**
      (#801 §11): `down()` recreates `space_activity_types` empty, so rolling the API back
      to a build that still serves those two routes reads "this Space hosts no
      Activities" — the same answer the removed UI gave for an unconfigured Space, so the
      rollback is degraded rather than broken. Nothing else ever read the table (not the
      calendar, not `class_sessions`, which carries its own `space_id`, not booking
      eligibility, not billing), and the surviving direction is the Activity Type's own
      `default_space_id`, which this migration does not touch. Capture
      `SELECT * FROM space_activity_types` before the deploy if any gym's assignments are
      worth keeping for reference.
- [ ] **Migration 199 must run *after* the API build that stops writing the Membership
      Fee Benefit's recurrence columns** (#814): it drops `quantity`,
      `frequency_interval` and `frequency_unit` from
      `promotion_membership_fee_benefits`. Run it first and the previous build's INSERT
      fails with `ER_BAD_FIELD_ERROR` on every save of a Membership Fee Benefit
      (`PUT /promotions/:id/membership-fee-benefit`) and on every
      `POST /promotions/:id/duplicate` — and `deploy.yml` runs `knex migrate:latest`
      before it restarts the API container, so this needs the API deployed on its own
      first (it runs fine against the old schema, which simply keeps the three columns at
      their defaults), then the migration. The same ordering as 176, 177, 179, 184 and
      197. No price moves in either order: nothing ever read those columns — the fee
      resolution takes `action`, `value`, `enabled` and `duration_months`, all of which
      this migration leaves alone — and applications snapshotted before #814 keep their
      old keys, which no caller looks at. Note that `deploy.yml` migrates *inside* the
      job that restarts the API, so one deploy cannot honour the order: merge the API
      change in a commit carrying no new migration, then the migration in a second.
- [ ] **Migration 199's `down()` restores the defaults, not the values** (#814): the three
      columns come back `1 / 1 / month` rather than whatever they held, and appended
      rather than back in their old position. Accepted for the same reason the drop is —
      nothing priced on them and nothing reads this table by ordinal — in the same way as
      migrations 175, 189 and 192. Capture
      `SELECT promotion_id, quantity, frequency_interval, frequency_unit FROM promotion_membership_fee_benefits`
      before the deploy if any gym's values are worth keeping for reference.
- [ ] **Migration 214 and the API build that renames the entity must ship together**
      (#949 stage 3): the migration renames `gym_charges` → `products`, its FK column and
      the two tables and three stored values beside it, and the same PR moves the API root
      to `/products`. There is no ordering that keeps *both* builds working, because this
      is a rename and not an add or a drop: the old build 500s with `ER_NO_SUCH_TABLE` /
      `ER_BAD_FIELD_ERROR` against the new schema, and the new build does the same against
      the old one. `deploy.yml` migrates inside the job that restarts the API, which is
      the right shape here — the window is the few seconds of the container restart, and
      the Financials pages are the only thing in it. Deploy the admin app in the same pass
      (it calls `/products` now; a stale bundle calling `/sellable-items` gets a 404), and
      expect `financials/sellable-items` and `financials/gym-charges` to keep redirecting
      to `financials/products` for older links.
- [ ] **Migration 214 rewrites `audit_logs.entity_type` for Products** (#949 stage 3,
      `Q1 C` on the thread): every historical row written as `gym_charge` becomes
      `product`, because that column is the key `AUDIT_ENTITY_REGISTRY` and the Audit
      Log's entity-type filter are built from — a registry with no `gym_charge` entry would
      leave those rows unnamed in the filter. The audited values (`previous_values` /
      `new_values`) are not touched. `down()` reverses it, so this is recoverable either
      way; capture `SELECT COUNT(*) FROM audit_logs WHERE entity_type = 'gym_charge'`
      before the deploy so the count can be compared afterwards.
- [ ] **Check who loses a session cap before migrating 177** (#635 stage 4, part 2):
      `activity_type_eligible_plans` grants access without a per-window limit, so a plan
      with `allowance_type = 'session_count'` silently becomes unlimited for that
      activity. Run
      `SELECT gym_id, COUNT(*) FROM plan_allowances WHERE allowance_type = 'session_count' GROUP BY gym_id`
      before the deploy; if any gym has rows, tell them the cap is going before it does.
- [ ] **Capture each activity's eligible plans before migrating 231** (#973 stage 1):
      `activity_type_eligible_plans` is dropped and deliberately **not** mapped onto
      Professional Services (§4), so every restricted activity becomes open to every
      member the morning after the deploy. The migration prints one log line per activity
      with the plan ids it named; also run
      `SELECT gym_id, activity_type_id, GROUP_CONCAT(membership_plan_id) FROM activity_type_eligible_plans GROUP BY gym_id, activity_type_id`
      beforehand and tell each affected gym to re-restrict those activities by Professional
      Service from the Activities page. The other direction matters too: a non-public
      activity that named **no** plan was blocked for everyone under #481 and is open to
      everyone under `Q3 open`, so also run
      `SELECT at.gym_id, at.id FROM activity_types at LEFT JOIN activity_type_eligible_plans atep ON atep.activity_type_id = at.id WHERE at.public_event = 0 AND at.deleted_at IS NULL AND atep.id IS NULL`
      (the migration logs both lists).
- [ ] **Migration 231 has no clean order with `deploy.yml`** (#973 stage 1): it creates
      the table the new build reads *and* drops the one the old build reads, and
      `deploy.yml` migrates before it restarts `fitness-api`. Between those two steps the
      previous build answers `500 ER_NO_SUCH_TABLE` on every non-public booking
      (`activity-eligibility.ts`' hook) and on `GET /activity-types/:id`; the reverse order
      breaks the new build instead. Deploy it at a quiet hour and accept the restart
      window (dev took it), or — if production has live bookings by then — split the
      drop into a later migration deployed after this build is live, the 176/177/184 order.
- [ ] **Migration 185 must run *before* the API build that writes `waived_billing`**
      (#635 stage 11): it widens the `billing_events.event_type` CHECK. It only accepts
      a type nothing writes yet, so it is safe to run against the current build — but the
      reverse order makes the first waived cycle of the night fail its INSERT with
      `ER_CHECK_CONSTRAINT_VIOLATED` and take the run's transaction with it. Migrate
      first, then deploy the API (the opposite order from 176/177/179/184, which drop
      tables the old build still reads).
- [ ] **Announce that a free month now bills nothing** (#635 stage 11): until this ships
      the nightly run charges `final_price` for every cycle, including one covered by a
      Plan's Free Period, its Bonus Duration or an applied Promotion's free month — the
      Billing Simulation and the member's My Membership page have shown €0 for those
      cycles since stages 8 and 10. Revenue for a gym selling free months will drop to
      what it was always quoting. Check who is affected before the deploy:
      `SELECT gym_id, COUNT(*) FROM user_memberships WHERE status = 'active' AND (free_periods > 0 OR bonus_periods > 0)` (the columns were named `free_months`/`bonus_months` until migration 201, #892).
- [ ] **`waived_billing` rows block migration 185's `down()`** (#635 stage 11): the
      ledger is append-only, so `down()` keeps the widened CHECK (and says so in the
      deploy output) rather than deleting rows to make the narrow one fit. Roll the API
      back first if the constraint has to narrow; the rows themselves are history and
      should stay.
- [ ] **Announce that a lapsed Promotion stops discounting** (#635 stage 15): migration
      191 makes date-aware Membership Fee pricing unconditional, so on the first run after
      the deploy a member whose promotional Free/Paid/Bonus months have already elapsed
      starts paying the regular fee. That is the correction the drift report existed to
      surface, and it *raises* real charges. There is no longer a report to read it from,
      so check who is affected before the deploy — active assignments carrying a standing
      Promotion whose timeline has ended:
      `SELECT um.gym_id, COUNT(*) FROM user_memberships um JOIN user_membership_promotions ump ON ump.user_membership_id = um.id AND ump.status = 'applied' WHERE um.status = 'active' GROUP BY um.gym_id`
      — then confirm each one's timeline against `promotions.free_months`/`paid_months`/`bonus_months`,
      and tell the gyms whose members will start paying more.
- [ ] **A negotiated price under a standing Promotion is not carried by migration 191**
      (#777): the migration's second backfill moves a pre-stage-15 price override from
      `final_price` into `membership_fee_price`, but skips an assignment that ever had a
      Promotion applied, in any status — a standing one has its discount baked into
      `final_price`, and a revoked one had the column recomputed from scratch at the revoke
      (to the catalogue fee, or to `base_price` = 0 under the legacy rule), so the agreed
      number is in neither column. Such an assignment is charged the Plan's catalogue price
      after the deploy; the `discount_reason` text is the only record of what was agreed.
      It also leaves a `final_price` written with no `discount_reason` (a pre-stage-15
      `PUT /user-memberships/:id`, or a Plan repricing pushed through
      `apply-to-assigned-plans`, which never wrote the frozen fee). Before running the
      migration, list every row whose two prices disagree and have each gym re-negotiate
      through `PUT /user-memberships/:id/billing-duration` — the migration logs the count
      it left behind, but the query only works while `final_price` still exists, so it
      has to run first:
      `SELECT um.id, um.gym_id, um.member_id, um.membership_fee_price, um.final_price, um.discount_reason, EXISTS (SELECT 1 FROM user_membership_promotions ump WHERE ump.user_membership_id = um.id) AS had_promotion FROM user_memberships um WHERE um.final_price IS NOT NULL AND um.membership_fee_price IS NOT NULL AND um.membership_fee_price <> um.final_price AND um.status NOT IN ('cancelled','expired') AND (um.discount_reason IS NULL OR TRIM(um.discount_reason) = '' OR EXISTS (SELECT 1 FROM user_membership_promotions ump WHERE ump.user_membership_id = um.id))`
- [ ] **Migration 191's `down()` cannot restore what `final_price` held** (#635 stage 15):
      the column comes back and is seeded from `membership_fee_price`, which is the closest
      honest value — the agreed-after-promotions numbers were derived from promotion
      snapshots the rollback does not replay. A rollback that has to bill the old way must
      be followed by an apply/revoke on each affected assignment (which is what used to
      recompute the column), or by restoring from backup.
- [ ] **Remove the legacy exercise media objects from the bucket** (#1420, last stage).
      Migration 277 dropped `exercises.image_url`, `image_thumbnail_url`, `video_url` and
      `video_thumbnail_url`; the gender-specific WebP media replaced them and nothing was
      migrated (the existing exercise media was test data). The objects those columns pointed
      at — the 2048 PNG pair, the MP4 with its 512 PNG poster, in the `exercises/images/` and
      `exercises/videos/` folders of `cordel/` and of every gym, plus anything left under the
      pre-#1035 `Exercises/Images/` and `Exercises/Videos/` — are still in R2. Run the purge
      (`node dist/scripts/purge-legacy-exercise-media.js` from the VPS; its workflow was removed) once per
      environment: a dry run first (the default) to read the list, then with `--execute`. It
      decides from object keys alone, so it does not matter whether it runs before or after the
      deploy that applies migration 277, a second run finds nothing, and it never touches a
      `-male`/`-female` WebP or MP4 or a folder marker.
- [ ] **Re-crop the exercise images stored before #1527's crop** (#1527 follow-up). Exercise
      uploads now centre-crop to the square; masters stored earlier still carry the transparent
      bands My Training shows as a grey strip. Run the re-crop
      (`node dist/scripts/recrop-exercise-images.js` from the VPS; its workflow was removed) once per environment: a dry run first
      (the default), then with `--execute`. It overwrites each master and thumbnail under the
      same key and writes no row, so a browser may show a cached copy until it refreshes; a
      second run finds nothing.
- [ ] **Migration 201 must run *before* the API build that reads `*_periods`** (#892):
      the rename of `free_months` / `paid_months` / `pay_beforehand_months` /
      `bonus_months` to `*_periods` on `membership_plans` and `user_memberships` is a
      breaking change in both directions — the old build queries the old names and the
      new build the new ones. Migrate first, then deploy the API (the same order as
      migration 185, #635 stage 11), and expect every request that prices a Membership
      Fee to fail in the window between them. `RENAME COLUMN` is an in-place metadata
      change in MySQL 8, and the migration pins `ALGORITHM=INPLACE, LOCK=NONE`
      so a server that cannot do it in place fails loudly instead of rebuilding
      `user_memberships` under a lock (migration 182's rule).
- [ ] **Capture the durations before rolling migration 201 back** (#892): the
      rename converts no values, so `down()` is value-safe *until* a 4-weekly
      Plan's durations are first edited under the new rule — after that the
      stored number means "N × 4 weeks" and the pre-#892 build a rollback
      restores would read it as N calendar months, which is a silent
      reinterpretation of a live contract. Capture
      `SELECT id, gym_id, free_periods, paid_periods, pay_beforehand_periods, bonus_periods FROM membership_plans`
      first, the way migration 189's item captures `billing_policies`.
- [ ] **Announce that a 4-weekly Plan's free and bonus windows get shorter** (#892):
      the four durations are counts of the Plan's own Billing Frequency periods now, so
      a Plan billed every 4 Weeks with `Free Period = 3` runs free for 84 days instead
      of three calendar months — and the cycles between the two readings start being
      charged on the first run after the deploy. It *raises* real charges, exactly as
      #635 stage 15 did. A Plan on the Month cadence is unaffected (1 × month is a
      month), so the check is narrow — active assignments whose cadence is not monthly
      and that still have a duration running:
      `SELECT um.gym_id, COUNT(*) FROM user_memberships um LEFT JOIN billing_policies bp ON bp.membership_plan_id = um.membership_plan_id AND bp.gym_id = um.gym_id WHERE um.status = 'active' AND COALESCE(um.recurring_billing_unit, bp.recurring_billing_unit) <> 'month' AND (um.free_periods > 0 OR um.bonus_periods > 0 OR um.pay_beforehand_periods > 0) GROUP BY um.gym_id`
      — tell those gyms before the deploy. Nothing is back-dated and no adjustment is
      written: the run prices each cycle as it comes.
- [ ] **Migration 258 (#1325 PR 3e-3) is one-way for two kinds of row.** Before running it against an environment with data, check what has no ProductSet version: `SELECT um.status, COUNT(*) FROM user_memberships um WHERE NOT EXISTS (SELECT 1 FROM product_sets ps WHERE ps.user_membership_id = um.id) GROUP BY um.status;`. A `draft` row with none is deleted (with its child rows), a `pending_payment` row with none is closed and its pending payment requests expired, and an `active`/`paused` one is given a superseded version and is not editable until it is re-committed. `down()` restores the columns from each assignment's latest version but not the deleted Drafts.
- [ ] **Migration 261 (#1325 PR 3e-4a) is one-way.** It deletes the assignment-keyed copies of benefit, Promotion and service rows once the assignment's latest version holds the same row, and re-points the rest to that version; `down()` is a no-op. Before running it, `SELECT COUNT(*) FROM user_membership_promotions WHERE product_set_id IS NULL AND user_membership_id IS NOT NULL;` (and the same for the other four tables) tells how many rows are in play; afterwards the count is 0 for every assignment that has a version (migration 258 guarantees one).
- [ ] **Migration 262 (#1325 PR 3e-4b) is one-way.** It drops `user_membership_members` (after copying it into the chain's `product_set_members`, which is what the same-named view now reads) and `user_membership_id` from five child tables, deleting any child row with no version. Before running it, `SELECT COUNT(*) FROM user_membership_session WHERE product_set_id IS NULL;` (and the other four tables) should be 0, and `SELECT COUNT(*) FROM user_membership_members umm WHERE NOT EXISTS (SELECT 1 FROM product_sets ps WHERE ps.user_membership_id = umm.user_membership_id);` counts the coverage rows that would be lost with the table. MySQL DDL is not transactional: a failed run is re-run, every step is guarded.
- [ ] **Migration 358 (#2125 stage 21) is one-way.** It copies each chain's coverage onto every plan snapshot, re-creates the `user_membership_members` view over `plan_snapshot_beneficiaries` and drops `product_set_members`. Check a multi-plan owner's covered Members per plan on the first deploy; `down()` throws.
- [ ] **Migration 373 (#2125 stage 22) adds `plan_snapshots.owner_is_beneficiary` with DEFAULT 1.** Existing plans keep their owner as a beneficiary; verify that no gym expects a payer who does not train to lose access before using `owner_is_beneficiary: false`.
- [ ] **Migration 419 (#2125 M6b-1) backfills `plan_snapshots.assignment_id` and the assignment-level columns.** After it runs, run `node dist/scripts/validate-plan-assignments.js` from the VPS and keep its output: identity checks must be clean, and the `lifecycle_mismatch` rows are the list the later M6b stages have to empty before `user_memberships` is dropped. The script writes nothing.
- [ ] **Migration 420 (#2125 M6b-2) must run before the new API image serves traffic** (the code reads `plan_snapshots.promotions_plan_snapshot_id` unconditionally). After deploying, run `node dist/scripts/settle-plan-assignments.js` from the VPS (dry run), then with `--execute`: it re-syncs the Active Product Sets whose plan snapshot is behind an assignment paused, resumed or cancelled before this stage, copying a shared snapshot rather than writing it. Then run `validate-plan-assignments.js` again; the `shared = 1` rows of `lifecycle_mismatch` for Active sets should be gone.
- [ ] **#2125 M6b-3 makes class-type access, center access and the schedule's access-locked flag read `plan_snapshots`, so the snapshots must agree with `user_memberships` before that image serves traffic.** Run the M6b-2 settle (`node dist/scripts/settle-plan-assignments.js --execute`) first, then `node dist/scripts/validate-plan-assignments.js`: a `lifecycle_mismatch` row whose `fields` name `status` or `ends_at` is a Member whose access would change with the deploy. Resolve each one (or accept it explicitly) before deploying. No migration in this stage.
- [ ] **#2125 M6b-4 makes the Professional Service wallet (plan and Promotion sessions) and the allowance renewals read `plan_snapshots`.** The same settle and validation as M6b-3 apply before that image serves traffic: a `lifecycle_mismatch` on `status`, `starts_at` or `ends_at` is a Member whose session balance would change. A snapshot copied by a lifecycle change between M6b-2 and this stage left its renewals and spent sessions on the previous snapshot's lines; check `plan_allowance_renewals` and `professional_service_consumptions` (`source_kind = 'plan_session'`) for rows naming a line of a snapshot that is no longer its assignment's current one, and re-point them by hand. No migration in this stage.
- [ ] **#2125 M6b-5 makes the Member card's Products badge, the Duo partner check and Home's *services not scheduled* task read `plan_snapshots`.** The same settle and validation as M6b-3 apply before that image serves traffic (`npm run plan-assignments:settle`, then `npm run plan-assignments:validate` clean on `status`, `member_id`, `starts_at` and `ends_at`). No migration in this stage.
- [ ] **#2125 M6b-6 states an ended plan on its plan snapshot.** Plans that ended before this stage (cancelled with nothing left to run, replaced, superseded) are not rewritten by the deploy: run `npm run plan-assignments:settle -- --execute` once after it (it now lists the Active Product Set of every owner holding such a plan and gives it a copy carrying the closed status), then `npm run plan-assignments:validate`. This must be clean before a later stage moves the Members list's Plan column, the New Member rule or the Past lists onto `plan_snapshots`. No migration in this stage.
- [ ] **#2125 M6b-7 puts an ended plan's end date on its plan snapshot.** Same step, run again after this deploy: `npm run plan-assignments:settle -- --execute` now also re-syncs the superseded Product Sets whose own snapshot of an ended plan lacks its status, `closed_at` or end date (written in place, no copy), then `npm run plan-assignments:validate`. A dry run reporting 0 is the condition for the stage that moves the Members list's Plan column, the New Member rule and the Past lists. No migration in this stage.
- [ ] **#2125 M6b-8 makes the Financials dashboard's assigned-plan count, Home's plan names and the card-removal check read `plan_snapshots`.** They ask only for running and paused plans, so the settle of M6b-3 is enough (`npm run plan-assignments:settle`, then `npm run plan-assignments:validate` clean on `status`, `member_id`, `starts_at` and `ends_at`) before that image serves traffic. No migration in this stage.
- [ ] **#2125 M6b-9 makes the One per Member plan check and the Members App's plan-choice check read `plan_snapshots`.** They ask only for running, paused and awaiting-payment plans, so the settle of M6b-3 is enough (`npm run plan-assignments:settle`, then `npm run plan-assignments:validate` clean on `status`, `member_id`, `starts_at` and `ends_at`) before that image serves traffic. No migration in this stage.
- [ ] **#2125 M6b-10 makes five readers resolve an assignment id through `plan_snapshots`** (the manual Billing Event append, the payment page's billing interval, the plan name beside a Billing Event's transactions, the Audit Log's Membership name). They read only the owner and the Membership Plan, so the condition is that every `user_memberships` row has a plan snapshot naming it that a Product Set links: `npm run plan-assignments:validate` reports no `assignment_without_snapshot` and is clean on `member_id` and `membership_plan_id` before that image serves traffic. An assignment with no such snapshot answers `404 Membership not found` on the manual append and shows no plan name or billing interval. No migration in this stage.
- [ ] **#3865 moves the 24-hour checkout expiry onto `billing_events.expires_at` (migration 533).** The backfill gives every open checkout a deadline no earlier than the old Product Set clock, so the first cleanup pass after the deploy may expire a batch of already-overdue checkouts at once. Expected; check the `pending_payments_expired` count of that run. A standalone purchase checkout now waits its 24 hours instead of being cancelled when its link lapses.
