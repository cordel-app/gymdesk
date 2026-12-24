# Mobile shell runbook (manual checks)

**What this is for:** nothing in CI builds the iOS or Android app — CI runs
`npm test` in `api/` only, and the two things that decide whether this shell
works (a signed build on a device, a push arriving on a phone) need a Mac, an
Apple Developer account and a Firebase project. `api/src/test/mobile-shell-profile.unit.test.ts`
and `apps/mobile/src/test/appProfile.test.ts` cover everything that *can* be
asserted offline: that no app identity is hard-coded, that the committed native
projects carry the stage-1 profile, and that the plugin versions match the
Members App's. Everything below is what a person still has to do.

The plan this belongs to is `docs/mobile-app.md` (WP3, [#1074](https://github.com/cordel-app/gymdesk/issues/1074)).
What must be true before publishing is `docs/go-to-production.md` §6.

---

## 0. The workspace

```bash
npm install                       # from the repository root; apps/mobile is a workspace
cd apps/mobile
npm run profile:show              # which app this build is for
```

**Node 22 or newer**, because `@capacitor/cli` declares `engines.node >= 22`.
`npm ci` only warns when it is lower (there is no `engine-strict` in this repository),
but every `cap` command below needs it. CI and the Docker images run Node 24, which
satisfies it; `profile:show` / `profile:apply` are plain `tsx` and run on any Node.

`profile:show` prints the resolved profile: the app id, the display name, the
URL the shell loads, the navigation allow-list and the URL schemes. It is
`profiles/<MOBILE_APP_PROFILE>.json` (default `cordel-fitness`, the stage-1
generic app) with each field overridden by its own `MOBILE_*` environment
variable — see `apps/mobile/.env.example`.

**There is no web build step.** The app loads the *deployed* Members App from
`server.url`; `www/` holds one local page, shown only by a build with no URL at
all.

## 1. Applying a profile

```bash
npm run profile:apply             # writes the profile into ios/ and android/
npm run sync                      # cap sync: web assets + plugins into both platforms
```

`cap add` seeds the Xcode project, `Info.plist`, Gradle and `strings.xml` from
`capacitor.config.ts` **once**, and `cap sync` then leaves those four alone — so
`profile:apply` is what moves them afterwards. It is idempotent: on an unchanged
profile it reports `already up to date`. Run it after changing a profile, after
switching `MOBILE_APP_PROFILE`, and before any release build.

It also copies the profile's Firebase config, if the profile directory has it:

| From | To |
|---|---|
| `profiles/<id>/google-services.json` | `android/app/google-services.json` |
| `profiles/<id>/GoogleService-Info.plist` | `ios/App/App/GoogleService-Info.plist` |

It writes the profile's **icon and launch screen** too (#4631, `src/nativeArtwork.ts`):
`profiles/<id>/icon.png` and `splash.png` become every launcher icon and launch screen of both
projects. The dev app has no artwork of its own and uses the generic app's; a gym's own app must
have both files.

Both Firebase files are gitignored on both sides — they belong to a Firebase project, not to
this repository. Without them the app still builds and runs; it just receives no
push (Gradle applies the google-services plugin only when the JSON is there, and
the iOS `AppDelegate` calls `FirebaseApp.configure()` only when the plist is in
the bundle). On Android that is true because `MainActivity` creates a placeholder
Firebase app when the JSON is absent; before that (#1077) the first sign-in
called the push plugin's `register()`, which threw an uncatchable native
exception and **crashed the app** — the member came back signed out. Registration
now reports `registrationError` instead, and the log line `No google-services.json:
push is unconfigured` is how to recognise such a build.

**In CI** the Android jobs of `mobile-build.yml` write
`profiles/<profile>/google-services.json` from the GitHub environment secret
`GOOGLE_SERVICES_JSON_B64` (the file base64-encoded) before `profile:apply`; an
environment without it builds with a warning and no push. Dev uses the Firebase
project `cordel-fitness-dev`; the API's `FCM_SERVICE_ACCOUNTS` in the same
environment holds that project's service account under `com.cordel.fitness.dev`.

**Check after an apply:** `git diff apps/mobile/ios apps/mobile/android` names
the Bundle ID / `applicationId`, the display name, the URL schemes and the
app-link host (`App.entitlements`' `applinks:…` and `@string/app_link_host`,
#1076 — both derived from the profile's `serverUrl`), and nothing else.

## 2. What is still to be supplied for the stage-1 app

These are configuration, not code, and each one is a `docs/go-to-production.md`
§6 item:

- **Icon and splash.** The committed projects carry the generic app's.
  Put `icon.png` (1024×1024, no transparency) and `splash.png` (2732×2732) in
  `profiles/<id>/`; `profile:apply` writes them into both platforms (#4631).
- **Google OAuth clients.** An **iOS** client bound to the Bundle ID and the
  **web** client Clerk holds. Set both as `MOBILE_GOOGLE_IOS_CLIENT_ID` /
  `MOBILE_GOOGLE_WEB_CLIENT_ID` (or in the profile) and run `profile:apply`,
  which registers Google's reversed-client-id URL scheme. The Members App needs
  the same pair as `NEXT_PUBLIC_GOOGLE_IOS_CLIENT_ID` /
  `NEXT_PUBLIC_GOOGLE_WEB_CLIENT_ID` in **its** build, or it renders no native
  Google button (WP2).
- **Sign in with Apple (#1075, iOS only).** Off by default. To turn it on: the
  *Sign in with Apple* capability on the App ID, Clerk's Apple connection (Services
  ID, Team ID, Key ID, private key), then `MOBILE_APPLE_SIGN_IN=true` (or
  `"appleSignIn": true` in the profile) and `profile:apply`, which writes the
  `com.apple.developer.applesignin` entitlement — a signed build that declares it
  without the capability fails to sign, which is why it is opt-in. The Members App
  needs `NEXT_PUBLIC_APPLE_SIGN_IN=true` (GitHub variable `APPLE_SIGN_IN`) in
  **its** build, or it renders no Apple button. **The Clerk token exchange in
  `lib/nativeSignIn.ts` is unverified** until the spike runs.
- **An Android OAuth client with the signing SHA-1** (`keytool -list -v -keystore …`),
  for the Google sheet on Android.
- **`FCM_SERVICE_ACCOUNTS`** on the API, keyed by this app's id
  (`com.cordel.fitness`) — #1072.
- **`MOBILE_APP_ASSOCIATIONS`** on the **Members App**, keyed by the same app id
  (#1076): the Apple **Team ID** and the Android **SHA-256** signing
  fingerprints. Until it is set,
  `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`
  answer `404`, neither platform verifies the domain, and a tapped invitation
  link opens in the browser and completes there. Note the Android value must
  include **Play App Signing's** fingerprint and not only the upload key's —
  Play re-signs the app, and an install verifies against the key it was signed
  with (`keytool -list -v -keystore …` gives a local key's; the Play Console's
  *App integrity* page gives Play's).
- **The *Associated Domains* capability** on the App ID in the Apple Developer
  portal. The entitlement is committed and `profile:apply` keeps it on the
  profile's own host, but the capability is what makes a provisioning profile
  carry it — without it a signed build fails to install or silently ignores
  universal links.
- **Clerk's Frontend API host in `allowNavigation`.** The shell opens any host not on
  `server.allowNavigation` in **Safari**, and a Clerk **development** instance sends the
  WebView through its own host (`<instance>.clerk.accounts.dev`) on first load. Found by
  running the shell in the simulator (2026-10-08, #1077): with only the Members App's host
  listed, launch hands the session to Safari instead of showing the app. For a dev build set
  `MOBILE_ALLOW_NAVIGATION="members.vdicube.com <instance>.clerk.accounts.dev"` (a space- or
  comma-separated list, overriding the profile). A **production** instance has its own
  Frontend API host, which belongs in the production profile's `allowNavigation` — check
  which host it uses and test the first launch with the app freshly installed.
- **The Firebase iOS SDK** is in the project (2026-12-08): the Swift package
  `firebase-ios-sdk`, product **FirebaseMessaging**, on the `App` target, **12.x**
  (`upToNextMajorVersion` from 12.19.3). Not 13: Firebase 13 needs
  `gtm-session-fetcher` ≥ 4, and GoogleSignIn 9 (through
  `@capgo/capacitor-social-login`) pins it below 4, so Swift Package Manager cannot
  resolve both — move to 13 only when the social-login plugin moves to GoogleSignIn 10.
  `Package.resolved` is gitignored, so a fresh checkout resolves the newest 12.x.
  The Swift that uses it is in `AppDelegate.swift`; what is still missing is the
  per-app `GoogleService-Info.plist` (above) and the APNs key in Firebase (§5d),
  and until both exist iOS registers its APNs token, which FCM cannot deliver to.

## 3. iOS — simulator

```bash
cd apps/mobile
npm run sync:ios
npm run open:ios                  # Xcode
```

In Xcode, once per machine: select a team under *Signing & Capabilities* (or use
*Sign to Run Locally* for the simulator), and check that **Push Notifications**
is listed as a capability.

| # | Check | Expected |
|---|---|---|
| 1 | Run on an iPhone simulator | The app launches and loads the Members App. **The first load on a clean install can take close to a minute** (the spike's own finding); the splash and then the Members App's own loading screen cover it |
| 2 | The header | Sits below the status bar — `TopBar` carries `safe-area-inset-top` (WP2) |
| 3 | Sign in with email and password | Session active; the gym's theme is applied after sign-in |
| 4 | Kill and reopen the app | Still signed in |
| 5 | *Continue with Google* (needs §2's clients) | The **native** sheet opens — it must not leave the app for Safari — and the app lands on the member's home. A `keychain error` here means the `keychain-access-groups` entitlement is not being applied: check `App.entitlements` is still referenced by `CODE_SIGN_ENTITLEMENTS` (a `CODE_SIGNING_ALLOWED=NO` build has none). `authorization_invalid` under the notice is Clerk refusing the token: a replayed one (the Google session was not cleared before `login()`) or one requested without a `nonce` — both are `useNativeGoogleSignIn`'s job, #1285 |
| 6 | Turn off the API, pull to retry | The Members App's error screen with a retry, never "you have no gym" (WP2's `NativeAppState`) |
| 7 | `xcrun simctl openurl booted "com.cordel.fitness://en/link?gym_id=1&__clerk_ticket=x"` | The app comes to the foreground on `/en/link` with the query intact |

A push cannot be tested on the simulator with FCM; §5 is where that happens.

**A simulator device shares its web session between apps.** Found 2026-10-08 (#1077): on one
simulator a *freshly installed* dev app (`com.cordel.fitness.dev`) opened already signed in as
the member another app on that simulator had signed in, because that device keeps one cookie jar
(`~/Library/Developer/CoreSimulator/Devices/<udid>/data/Library/Cookies/Cookies.binarycookies`)
holding the Clerk session cookies, outside both apps' containers. The same install on a second,
fresh simulator started signed out, and so did Android. It is a simulator artefact, not an app
bug; a real iPhone keeps each app's web data separate, but that is **not yet verified on a
device**. To test a signed-out start, sign out first, run `xcrun simctl erase <udid>`, or use a
second simulator. A clean first load can take 30–60 seconds (blank page) before the landing page
appears.

## 4. Android — emulator

```bash
cd apps/mobile
npm run sync:android
npm run open:android              # Android Studio
```

| # | Check | Expected |
|---|---|---|
| 1 | Run on an emulator (API 34+) | Launches and loads the Members App |
| 2 | Sign in, kill, reopen | Still signed in |
| 3 | The back button on a sub-page | Navigates back inside the app rather than closing it |
| 4 | `adb shell am start -a android.intent.action.VIEW -d "com.cordel.fitness://en/link?gym_id=1&__clerk_ticket=x"` | Foregrounds the running app on `/en/link`, not a second instance (`launchMode="singleTask"`) |
| 5 | Notification permission on first sign-in | The system prompt appears (`POST_NOTIFICATIONS` is declared) |

## 5. Physical devices — the checks that decide the acceptance criteria

Needs the Apple Developer account, a real signing identity and the Firebase
project from §2.

| # | Check | Expected |
|---|---|---|
| 1 | Install on a physical iPhone and on a physical Android phone | Both launch and load the Members App |
| 2 | Google sign-in on each, then *Log out* (the avatar menu, #1282) and Google again | Session active **inside** the app, persisted across a restart; the second sign-in shows the account sheet again rather than failing with `authorization_invalid` (#1285). Verified on the iOS simulator and the Android emulator on 2026-10-09 |
| 3 | A **first-time** Google sign-in by an invited member, under Clerk's restricted mode | Still open from WP2 — the spike used a user that already existed. If it fails, the fix belongs in `POST /me/link` (match by email + `gym_id`), never in the frontend |
| 4 | `SELECT platform, app_id, LEFT(token, 12) FROM member_device_tokens WHERE member_id = ?` after signing in | One row per device, `app_id` = this app's Bundle ID / package. **On iOS the token must be the FCM token** (~160 characters, mixed case with `:` and `-`), not a 64-character hex APNs token — a hex token means §2's Firebase package step was skipped |
| 5 | Trigger any member notification (a booking confirmation is the cheapest) | The banner arrives on both phones; the API's own log says `push` and not `skipped` |
| 6 | Tap the banner | The app opens `/{locale}/notifications` (WP2: one destination, no per-type route) |
| 7 | Sign out, then trigger another notification | No banner — the token was deleted *before* the session that authenticated the delete ended (WP2's `unregisterPushToken()`) |
| 8 | Sign in as a different member on the **same** handset, then notify the first member | No banner on that handset: `UNIQUE (platform, token)` is global and the `POST` re-points the row to whoever signed in last (#1072) |
| 9 | Release the Members App web build while the app is open and reopen it | The new web release is live with no store review (§2 of the plan) |
| 10 | `curl -i https://<members host>/.well-known/apple-app-site-association` and `…/assetlinks.json` | `200`, `Content-Type: application/json`, **no redirect**, and the `appID` / `package_name` of this build. A `404` means `MOBILE_APP_ASSOCIATIONS` is unset (#1076) |
| 11 | Tap an invitation link in **Notes** and in **Mail**, on each phone | A link on our own domain opens the app. A real **Clerk** invitation email links to Clerk's domain, so it opens the browser on `/{locale}/link`, which offers **Open in the app**: tapping it opens the app and completes the invitation (needs `NEXT_PUBLIC_MOBILE_APP_SCHEME` in the Members App build, GitHub variable `MOBILE_APP_SCHEME`). On Android check `adb shell pm get-app-links <package>` reads `verified` first — an unverified domain opens the browser |
| 11a | (#4452) Website sign-up and an Admin member invitation on a phone, with the app installed and without it; Gmail, iOS Mail and Outlook | With the app: the email button (`/{locale}/link#…`) opens the app and the member ends up signed in. Without it: the browser completes the sign-up as before. Outlook's Safe Links may open the browser; that must still complete. A **staff** invitation still lands on the Admin app |
| 11c | (#4452) Open the Members website in Safari on an iPhone and in Chrome on Android | iPhone: Safari's own banner shows *Open* / *Get* (needs `MOBILE_APP_STORE_ID` and the App Store listing live). Android: the strip shows *Open in the app* and/or *Get it on Google Play*; dismissed, it stays hidden for 14 days. Neither on `/link`, sign-in, the payment pages, a computer or inside the app |
| 11b | Tap `https://<members host>/ca/training?date=<a day with a workout>` (#4431) with the app closed, with it open, and signed out | The app opens on My Training on that day; signed out, sign-in first and then that day. Repeat for `/calendar`, `/nutrition`, `/goals`, `/notifications`. Android needs the release carrying the new `pathPattern`s; iOS picks the paths up from the published AASA (cached by Apple for up to a day) |
| 12 | The same link with the app **not** installed | Opens in the browser and still completes |
| 13 | The same link from a mail client's own in-app browser | May open in that browser rather than the app. Known caveat, not a defect — the flow never depends on the app receiving the link |

## 5b. Getting a test build from CI (#1077)

`.github/workflows/mobile-build.yml` builds the shell without anyone's laptop. Run it from
*Actions → Mobile build → Run workflow* (pick `dev` or `pro`), or push a `mobile-v*` tag; it
also runs on a PR that touches `apps/mobile/`. Two test-build jobs (and a release job, §5c):

**Builds are versioned and published.** The version people read is `apps/mobile/package.json`'s
`version`, and the build number is the workflow's run number (it only goes up: Android's
`versionCode`, iOS's `CURRENT_PROJECT_VERSION`), so a build reads `1.0.0 (57)` and its file is
`cordel-fitness-dev-1.0.0-b57-<sha>.apk`. Every run **except a pull request's** also uploads the
**Android** build to the environment's bucket (the iOS simulator build is only a workflow
artifact: it cannot be installed on a phone, so it is never published), and **Cordel → Mobile
builds** lists them newest first with a Download button (superadmin only, read-only; `api/src/domain/mobileBuilds.ts`). The workflow is
the only writer (`.github/scripts/publish-mobile-build.sh`) and keeps the newest 20 per app and
platform. The `dev` page shows the dev bucket's builds and the `pro` page the pro bucket's. The
upload needs the environment's existing `CLOUDFLARE_R2_*` settings and skips with a warning
without them. The page also carries an **iPhone (TestFlight)** card with an *Open in TestFlight*
button, disabled until the API has `MOBILE_TESTFLIGHT_URL` (a GitHub variable per environment,
forwarded by `deploy.yml`, which must be a `https://testflight.apple.com/…` link): an iPhone
cannot install a downloaded file, so it gets a link and never a download.

- **Android debug APK** — download the artifact (it is a zip holding the APK), unzip, and open
  the APK on the phone (allow installs from that app). It loads the environment's Members App
  (`CORDEL_FITNESS_MEMBERS_URL`) and is signed with the shared debug keystore, whose SHA-1
  (`90:4A:F4:…:87:47`) is the one registered in the Google Android OAuth client; the job summary
  prints the SHA-1 it actually used. Without the `ANDROID_DEBUG_KEYSTORE_B64` secret Gradle
  makes a new key and Google sign-in is refused on that build.
- **iOS simulator build (ad-hoc signed)** — a build check, kept as a workflow artifact and **not
  published** to the Mobile builds page, and an app for a Mac's simulator
  (`xcrun simctl install booted App.app`). It **cannot** be installed on an iPhone; that needs a
  signed build and the Apple Developer account.

**One app per environment.** `dev` builds the `cordel-fitness-dev` profile
(`com.cordel.fitness.dev`, "Cordel Fitness Dev", the dev Clerk host already in its
`allowNavigation`) and `pro` builds `cordel-fitness` (`com.cordel.fitness`, "Cordel Fitness"), so
the two have different app ids and install side by side instead of one over the other. That is
four apps in all — Android and iOS, dev and pro — but only two ids, and a third environment is a
third profile file. Each app id needs its **own** Google clients (an Android client per package +
SHA-1, an iOS client per bundle ID), Firebase app, `FCM_SERVICE_ACCOUNTS` /
`MOBILE_APP_ASSOCIATIONS` entry and Apple App ID. The dev app id has its Google clients in project
`cordel-fitness-pro` (an Android client for `com.cordel.fitness.dev` with the shared debug SHA-1
and an iOS client for that bundle ID, which is what the `dev` environment's
`NEXT_PUBLIC_GOOGLE_IOS_CLIENT_ID` points at). Push registration names the app's own id
(`App.getInfo().id`, #1077), so a dev device's token is filed under `com.cordel.fitness.dev`; and
the dev web build's `MOBILE_APP_SCHEME` is `com.cordel.fitness.dev`, so *Open in the app* on the
dev site opens the dev app. Checked on the Android emulator and the iOS simulator (2026-10-08)
with the CI-built dev apps: sign-in screen, the `com.cordel.fitness.dev://en/link` link reaching
`/link` in the dev app, the header below the status bar, no crash when push registration runs
without a Firebase config. **Not** checked: a Google sign-in (no Google account on either
device), an actual push, or a device. Pro needs the same set of clients, secrets and
`MOBILE_APP_SCHEME` before its first build.

**The production app loads `pro` (2026-12-04).** The `cordel-fitness` profile names
`https://members-fitness.cordel.tech`, and its committed app-link host follows it. Its
`allowNavigation` also lists Clerk Production's hosts, `clerk.cordel.tech` (Frontend API) and
`accounts.cordel.tech` (account pages). The `pro` variable `MOBILE_ALLOW_NAVIGATION`, when set,
replaces that list in a CI build, so change both together. A build only loads `pro` when it is run
with **`environment=pro`** (`gh workflow run mobile-build.yml --ref main -f environment=pro -f release=true`): the
environment's `CORDEL_FITNESS_MEMBERS_URL` overrides the profile, so `environment=dev
-f app=cordel-fitness` still produces an app that loads members.vdicube.com. Before that run the
`pro` environment needs what the build reads and `dev` already has: `GOOGLE_SERVICES_JSON_B64`,
`ANDROID_DEBUG_KEYSTORE_B64`, the four `ANDROID_UPLOAD_*` secrets with `ANDROID_UPLOAD_KEY_SHA256`,
`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` and `FCM_SERVICE_ACCOUNTS` (secrets), and the variables
`MOBILE_APP_ASSOCIATIONS` (with the `com.cordel.fitness` entry) and
`MOBILE_APP_SCHEME=com.cordel.fitness`, followed by a redeploy of the API and the Members App. Versions already installed keep loading
vdicube until they update, so the `dev` site keeps serving them.

**Building the production app against the `dev` backend (decided 2026-12-02, superseded above).**
Until the `pro` environment existed, `com.cordel.fitness` was published to Google Play loading
members.vdicube.com. The workflow's **app** input picks the profile independently of the environment:
`gh workflow run mobile-build.yml --ref main -f environment=dev -f app=cordel-fitness -f release=true`.
The environment still decides everything the build gets (`CORDEL_FITNESS_MEMBERS_URL`,
`MOBILE_ALLOW_NAVIGATION`, the Google client ids, `GOOGLE_SERVICES_JSON_B64`, the upload key and
the Play service account), so before the first run:

- Play Console (the personal account): create the app `com.cordel.fitness` ("Cordel Fitness") and
  give the `play-publisher-dev` service account release rights on it too. The `dev` upload key may
  be reused; Play App Signing gives the new app its **own** signing key, whose fingerprints are
  under App integrity once the first AAB is uploaded.
- Firebase: add the Android app `com.cordel.fitness` to the same project and re-download
  `google-services.json` (it then lists both apps) into `GOOGLE_SERVICES_JSON_B64`.
- Google Cloud `cordel-fitness-pro`: an Android OAuth client for `com.cordel.fitness` with the
  shared debug SHA-1 and the new app's Play signing SHA-1.
- `dev` environment: add a `com.cordel.fitness` entry to `MOBILE_APP_ASSOCIATIONS` (the new Play
  signing SHA-256; base64, as the existing value) and to `FCM_SERVICE_ACCOUNTS`, then redeploy the
  API and the Members App.
- Add the future cordel.tech Members App host to the `dev` `MOBILE_ALLOW_NAVIGATION` before the
  first public build, so the switch can later be a redirect from vdicube instead of a blank app on
  versions nobody updated; keep vdicube serving or redirecting until they have.
- `MOBILE_APP_SCHEME` on `dev` stays `com.cordel.fitness.dev`, so the site's *Open in the app*
  opens the dev app, not this one.

Per-environment inputs: `CORDEL_FITNESS_MEMBERS_URL` (variable, already used by the web deploy),
`MOBILE_ALLOW_NAVIGATION` (variable — **must include the Clerk Frontend API host**, see §2),
`NEXT_PUBLIC_GOOGLE_*_CLIENT_ID` (secrets, reused as the shell's Google clients) and
`ANDROID_DEBUG_KEYSTORE_B64` (secret; `base64 < ~/.android/debug.keystore`). Artifacts are kept 30
days (Android) / 14 days (iOS). The debug keystore is a throwaway with the well-known password
`android`; a release build needs a real upload key — §5c.

## 5c. Release builds for Google Play (#1077)

The same workflow has a third job, **Android release AAB (signed)** (`android-release`). It runs
only on a `mobile-v*` tag or a manual run with **release** ticked, **never on a pull request**
(it holds the upload key; `api/src/test/mobile-release-build.unit.test.ts` is the gate). It builds
`./gradlew bundleRelease` signed with the Play **upload key**, checks the AAB's signer against
`ANDROID_UPLOAD_KEY_SHA256` (a wrong or missing signature fails the job, not the Play Console),
keeps the AAB as a workflow artifact for 30 days and prints both upload-key fingerprints in the
summary. It is **never** published to Cordel → Mobile builds: an AAB cannot be installed by hand.
Being the same workflow, its `versionCode` is the same run number the debug builds use, so it
only ever goes up.

**The upload key (once, by hand).** One key for the developer account, not per app id:

```bash
keytool -genkeypair -v -keystore upload.keystore -alias upload -keyalg RSA -keysize 4096 -validity 9125
```

Keep the keystore and both passwords in the password manager: a lost upload key means asking
Google for a reset. Then set, in **each** environment that builds a release (`dev`, `pro`):

| Secret | Value |
| --- | --- |
| `ANDROID_UPLOAD_KEYSTORE_B64` | `base64 < upload.keystore` |
| `ANDROID_UPLOAD_STORE_PASSWORD` | the keystore password |
| `ANDROID_UPLOAD_KEY_ALIAS` | `upload` |
| `ANDROID_UPLOAD_KEY_PASSWORD` | the key password |
| `ANDROID_UPLOAD_KEY_SHA256` | `keytool -list -v -keystore upload.keystore` → the SHA-256 line (colons optional) |

Gradle reads them from the environment (`apps/mobile/android/app/build.gradle`); nothing is
committed, and a local `bundleRelease` without them is simply unsigned.

**Uploading to Play.** With a `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` secret (a Google Cloud service
account invited in the Play Console with release rights for the app) the job uploads the AAB to the
**internal** track of the profile's own app id. Without it the step is skipped with a warning. A
Play app that has never been published accepts only **draft** releases, so the status is `draft`
unless the environment variable `GOOGLE_PLAY_RELEASE_STATUS` says `completed`; the very first
upload of a new app must be made by hand in the Play Console anyway, which is also when **Play
App Signing** is enabled.

**Fingerprints.** Play re-signs the app with its own **app signing key**, so a device sees that
key, not the upload key. Google sign-in (the Android OAuth client) and App Links
(`MOBILE_APP_ASSOCIATIONS`) need Play App Signing's SHA-1 / SHA-256 from *Play Console → App
integrity* — the upload key's fingerprints in the job summary are for checking the upload only.

## 5d. Release builds for the App Store (TestFlight)

The workflow's fourth job, **iOS release (signed, TestFlight)** (`ios-release`), runs on the same
triggers as `android-release` — a `mobile-v*` tag or a manual run with **release** ticked, never a
pull request (`api/src/test/mobile-release-build.unit.test.ts` is the gate). Its first step checks
the environment's Apple settings and, while any is missing, **skips every other step with a
notice** instead of failing: the Apple Developer account does not exist yet, and a release tag must
still produce the Android build.

With the settings in place it: writes `GoogleService-Info.plist` from the environment, runs
`profile:apply` and `cap sync ios`, sets `aps-environment` to **`production`** in `App.entitlements`
(the committed value is `development`, which simulator and debug builds need), archives the
**Release** configuration with the run number as `CURRENT_PROJECT_VERSION` (the same number the
Android builds take as `versionCode`, so it only ever goes up) and the package version as
`MARKETING_VERSION`, exports it with `method: app-store-connect`, **refuses an exported app whose
`aps-environment` is not `production` or whose Bundle ID is not the profile's**, keeps the `.ipa` as
a workflow artifact for 30 days and uploads it to App Store Connect with `xcrun altool`. The build
then appears in TestFlight once Apple has processed it; submitting it for review stays a person's
step in App Store Connect. It is never published to Cordel → Mobile builds.

**Signing is cloud-managed**: no certificate, `.p12` or provisioning profile is kept anywhere.
`xcodebuild -allowProvisioningUpdates` with an App Store Connect API key creates (or reuses) the
Apple Distribution certificate and the App Store profile itself, which needs a key with the
**Admin** role. Set, in the `pro` environment (and in `dev` only to rehearse with
`com.cordel.fitness.dev`):

| Name | Kind | Value |
| --- | --- | --- |
| `APPLE_TEAM_ID` | variable | the organization account's Team ID (Membership details) |
| `APP_STORE_CONNECT_API_KEY_ID` | secret | the key's ID (App Store Connect → Users and Access → Integrations → Team keys) |
| `APP_STORE_CONNECT_API_ISSUER_ID` | secret | the Issuer ID shown above the key list |
| `APP_STORE_CONNECT_API_KEY_P8_B64` | secret | `base64 < AuthKey_<id>.p8` (the file downloads once; keep it in the password manager) |
| `GOOGLE_SERVICE_INFO_PLIST_B64` | secret | `base64 < GoogleService-Info.plist` of the environment's Firebase iOS app (push) |
| `MOBILE_APPLE_SIGN_IN` | variable | `true` only once Sign in with Apple is enabled on the App ID and in Clerk (§2) |

**Once, by hand, before the first run** (all on the organization account; never register
`com.cordel.fitness` on a personal one, `docs/go-to-production.md` §6):

1. **Identifiers → App ID** `com.cordel.fitness` with **Push Notifications**, **Associated
   Domains** and, when it is turned on, **Sign in with Apple**.
2. **Keys → APNs key** (`.p8`), uploaded to the pro Firebase project (*Project settings → Cloud
   Messaging → Apple app configuration*), and the iOS app `com.cordel.fitness` added to that
   project to get `GoogleService-Info.plist`.
3. **App Store Connect → Apps → New App**: platform iOS, name *Cordel Fitness*, primary language
   English (U.S.), Bundle ID `com.cordel.fitness`, SKU `cordel-fitness`.
4. The **Team ID** into the pro `MOBILE_APP_ASSOCIATIONS` (`apple_team_id`) and a Members App
   redeploy, so `/.well-known/apple-app-site-association` names the app.
5. Run it: `gh workflow run mobile-build.yml --ref main -f environment=pro -f release=true`.
   The first build processed by Apple gets the **export compliance** answer from
   `ITSAppUsesNonExemptEncryption = false` in `Info.plist` (HTTPS only), so TestFlight asks nothing.

**The listing** (name, subtitle, keywords, description, review notes and the privacy label draft
in en/es/ca) is `apps/mobile/store/app-store/listing.md`, with `check-lengths.mjs` beside it, and
the iPhone 6.9" screenshots are in `apps/mobile/store/app-store/screenshots/`. App Review signs in
with the demo member `play-review+clerk_test@cordel.tech` (code `424242`, no password).

**Before submitting for review, on a physical iPhone from TestFlight:** sign in with email code,
with Google and (if on) with Apple; a push arrives with the app closed and its tap opens Alerts; an
invitation link opens the app; the camera opens from Profile → photo.

## 6. Switching profile (the stage-2 rehearsal)

The acceptance criterion *"changing the app profile needs configuration only, no
code change"* is checked like this — it needs no Mac:

```bash
cd apps/mobile
MOBILE_APP_ID=com.example.gymx MOBILE_APP_NAME="Gym X" \
  MOBILE_SERVER_URL=https://members.example.com npm run profile:apply
git diff --stat apps/mobile                 # the native projects only, no source file
git checkout -- ios android && npm run profile:apply   # back to the stage-1 app
```

A real second app is a second file in `profiles/`, its own Bundle ID / package,
its own Google clients, its own Firebase app, its own signing identity, its own
key in `MOBILE_APP_ASSOCIATIONS` (#1076) and its own store listing — and no change to any `.ts`, `.swift` or `.kt` in this
workspace. Read `docs/mobile-app.md` §4's open risks (Apple guideline 4.2.6
above all) before promising a gym its own app.

## 7. A gym's own app (EFORGE, #4631)

EFORGE's app is the `eforge` profile: **EFORGE** under the icon, *EFORGE Training Club* in the
stores, app id `es.eforge.app` (never changed once published), loading the same `pro` Members App.

**A test APK, before EFORGE has any store account:**

```bash
gh workflow run mobile-build.yml --ref main -f environment=pro -f app=eforge
```

The file is `eforge-on-pro-<version>-b<n>-<sha>.apk`, also listed in Cordel → Mobile builds on
`pro`. Until the steps below are done it signs in by email only, receives no push, and shows no
EFORGE branding before sign-in. An environment's Firebase config that does not list the app builds
it without push, with a warning.

**To complete it, in this order:**

1. **Google Cloud** (the project of the other clients): an Android OAuth client for
   `es.eforge.app` with the shared debug SHA-1 (the job summary prints it), later also with the
   SHA-1 of EFORGE's upload key and of Play App Signing.
2. **Firebase**, `pro` project: add the Android app `es.eforge.app` and download
   `google-services.json` again (it lists every app of the project) into the `pro` secret
   `GOOGLE_SERVICES_JSON_B64`. Add the app id to `FCM_SERVICE_ACCOUNTS` (same service account) and
   redeploy the API.
3. **Cordel → Gyms → EFORGE** on `pro`: app ID `es.eforge.app`. From then on the app is EFORGE's
   alone: its branding on the welcome and sign-in screens, and nobody who is not a member gets in
   (#4629, #4636). Leave the **URL scheme empty until EFORGE's app is in the stores**: the scheme
   makes *Open in the app* on every EFORGE invitation open EFORGE's app, which members do not have
   yet; empty, it keeps opening Cordel Fitness. Then set it to `es.eforge.app`.
4. **`MOBILE_APP_ASSOCIATIONS`** on `pro`: an `es.eforge.app` entry with the signing SHA-256, and
   the Team ID when EFORGE's Apple account exists. Redeploy the Members App.

**The store listings** (both stores, es/ca/en, with what is still pending) are
`apps/mobile/store/eforge/listing.md`; EFORGE approves them before they are published.

**To release it**, once EFORGE's own accounts exist (#4630), complete the GitHub environment
**`pro-eforge`** (created, deployment branch `main` only, with `CORDEL_FITNESS_MEMBERS_URL` and
`MOBILE_ALLOW_NAVIGATION` as in `pro`) with EFORGE's own `ANDROID_UPLOAD_*`,
`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, `APPLE_TEAM_ID`, `APP_STORE_CONNECT_*` and Firebase configs.
`environment=pro-eforge` builds the `eforge` profile by default. The release jobs **refuse** the
`eforge` profile from any other environment, and any other profile from `pro-eforge`: signed with
another team, the app id would belong to the wrong account.

**Google sign-in on iPhone.** A Google iOS client is bound to one Bundle ID and one Members App
deployment serves every app, so a gym's own app gets its client from the variable
`GOOGLE_IOS_CLIENT_IDS_BY_APP` of the environment that deploys the Members App (`pro`), as
`es.eforge.app=<client id>` (comma separated for several). The same client id is the `pro-eforge`
secret `NEXT_PUBLIC_GOOGLE_IOS_CLIENT_ID`, which registers its URL scheme in the app. Redeploy the
Members App after setting it. Until then EFORGE's iPhone app shows no Google button. Android does
not need this.

**Open before an iOS release.** Sign in with Apple from a second Bundle ID against Clerk Production
is not verified, and the Members App's Apple button is on for every iOS app: turn on
`MOBILE_APPLE_SIGN_IN` in `pro-eforge` together with the capability on EFORGE's App ID.
