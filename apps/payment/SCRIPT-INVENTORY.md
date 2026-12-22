# Payment page third-party script inventory

| Script | URL | Purpose | Integrity | Added |
|---|---|---|---|---|
| monei.js | `https://js.monei.com/v3/monei.js` | MONEI Card Input iframe + `confirmPayment` | Compared daily with the reviewed copy (`monei-js.json`) | 2026-09-03 |

No other third-party script is loaded. Local scripts: `/js/i18n.js`, `/js/utils.js`, `/js/checkout.js`.

## Why there is no SRI hash

Checked on 2026-12-22. Do not add an `integrity` attribute: it would stop every payment.

- MONEI's CDN sends no `Access-Control-Allow-Origin`, so the browser refuses to run the script with `integrity` at all.
- MONEI publishes one unversioned URL and changes the file in place, so a hash would also break at its next release.
- MONEI's documentation says to load it from `js.monei.com` always, never from our own host.

If MONEI ever offers a versioned URL with a published hash, use it and drop the daily check.

## What protects the page instead

- **Daily check:** `.github/workflows/payment-script-check.yml` compares the live script with `monei-js.json` and fails when it differs.
- **Content-Security-Policy** (`templates/default.conf.template`): scripts load only from this host and MONEI, and requests, images and forms go only to them.
- The card fields are inside MONEI's own iframe, which this page cannot read.

The check is a detective control: it sees a change up to a day late, and only what the CDN serves to GitHub.

## When the check fails

1. Read the report in the failed run. A host outside `monei.com` that was not there before is the thing to worry about.
2. Ask MONEI what changed if the report does not make it clear. If it cannot be explained, treat the payment page as compromised: take it offline and contact MONEI.
3. Make a test payment on `dev`.
4. Run `node .github/scripts/check-monei-js.mjs --accept` and open a PR with the new `monei-js.json`.

## PCI DSS

SAQ A for v4.0.1 (January 2025) no longer includes requirements 6.4.3 and 11.6.1. The merchant confirms instead that the site is not susceptible to script attacks; PCI SSC FAQ 1588 accepts techniques like the ones above as a way to do so. Whoever signs the SAQ decides whether they are enough.
