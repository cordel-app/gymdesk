# App Store listing — Cordel Fitness (`com.cordel.fitness`)

The text to paste into App Store Connect for the production app, in the three languages the
Play listing already has. The name and description are the Play listing's default listing
(Play Console → *Store listings* → *Default store listing*, as sent to review on 2026-12-08),
so the two stores say the same thing; the fields Play does not have (subtitle, keywords,
promotional text, review notes) are written here. Character limits are App Store Connect's;
`node apps/mobile/store/app-store/check-lengths.mjs` checks them.

Screenshots are in `screenshots/` (iPhone 6.9", 1320 × 2868, taken in the iOS Simulator against
pro with the App Review account `app-review+clerk_test@cordel.tech`): home, calendar,
training, nutrition, products, bookings and goals. App Store Connect accepts the 6.9" set alone for every iPhone.

| App Store Connect field | Value |
| --- | --- |
| Primary language | English (U.S.) — add Spanish (Spain) and Catalan as localizations |
| Category | Health & Fitness (secondary: Lifestyle) |
| Price | Free, no in-app purchases (payments are the gym's, made on the web page the gym sends) |
| Availability | Spain (as on Play; Andorra can be added on the App Store, which Play does not offer) |
| Support URL | https://fitness.cordel.tech/ — contact support@cordel.tech |
| Marketing URL | https://fitness.cordel.tech/ |
| Privacy Policy URL | https://fitness.cordel.tech/en/privacy (es: `/es/privacy`, ca: `/ca/privacy`) |
| Account deletion | https://fitness.cordel.tech/en/privacy#delete-account (guideline 5.1.1(v)) |
| Copyright | 2026 Cordel |
| Age rating | 4+ (no objectionable content; answer *None* to every questionnaire item) |
| Content rights | Contains no third-party content |

---

## English (U.S.) — `en-US`

**Name** (30): Cordel Fitness

**Subtitle** (30): Training, bookings, nutrition

**Promotional text** (170):
Your gym in your pocket: book classes, follow your training plan and nutrition, and track your goals.

**Keywords** (100):
gym,fitness,workout,training,booking,classes,nutrition,trainer,progress,goals,health,sport

**Description** (4000):

```
Cordel Fitness is your companion for staying active and reaching your fitness goals.
Organise your workouts, book activities and sessions, check your nutrition plans and track your progress, all in one place.
With Cordel Fitness, you can:

* View your workout routines and training plans.
* Manage your bookings and upcoming sessions.
* Access your nutrition plans.
* Set goals and track your progress.
* Explore available products, services and plans.
* Keep your calendar and notifications close at hand.

Everything you need to organise your fitness routine and stay motivated, in one app.
Cordel Fitness. Your training, your pace.
```

**What's New in This Version**: First release.

---

## Spanish (Spain) — `es-ES`

**Name**: Cordel Fitness

**Subtitle**: Entreno, reservas y nutrición

**Promotional text**:
Tu gimnasio en el bolsillo: reserva clases, sigue tu plan de entrenamiento y de nutrición, y tus objetivos.

**Keywords**:
gimnasio,fitness,entreno,entrenamiento,reservas,clases,nutrición,entrenador,progreso,objetivos,salud

**Description**:

```
Cordel Fitness es tu compañero para cuidar tu forma física y alcanzar tus objetivos.
Organiza tus entrenamientos, reserva actividades y sesiones, consulta tus planes de nutrición y sigue tu progreso desde un solo lugar.
Con Cordel Fitness podrás:

* Consultar tus rutinas y planes de entrenamiento.
* Gestionar tus reservas y próximas sesiones.
* Acceder a tus planes de nutrición.
* Definir objetivos y seguir tu evolución.
* Consultar productos, servicios y planes disponibles.
* Tener tu calendario y notificaciones siempre a mano.

Todo lo que necesitas para organizar tu actividad y mantenerte motivado, en una sola app.
Cordel Fitness. Tu entrenamiento, a tu ritmo.
```

**Novedades de esta versión**: Primera versión.

---

## Catalan — `ca`

**Name**: Cordel Fitness

**Subtitle**: Entrena, reserva i nutrició

**Promotional text**:
El teu gimnàs a la butxaca: reserva classes, segueix el teu pla d'entrenament i de nutrició, i els teus objectius.

**Keywords**:
gimnàs,fitness,entrenament,reserves,classes,nutrició,entrenador,progrés,objectius,salut,esport

**Description**:

```
Cordel Fitness és el teu company per cuidar la teva forma física i assolir els teus objectius.
Organitza els teus entrenaments, reserva activitats i sessions, consulta els teus plans de nutrició i segueix el teu progrés des d'un sol lloc.
Amb Cordel Fitness podràs:

* Consultar les teves rutines i plans d'entrenament.
* Gestionar les teves reserves i properes sessions.
* Accedir als teus plans de nutrició.
* Definir objectius i seguir la teva evolució.
* Consultar productes, serveis i plans disponibles.
* Tenir el calendari i les notificacions sempre a mà.

Tot el que necessites per organitzar la teva activitat i mantenir-te motivat, en una sola app.
Cordel Fitness. El teu entrenament, al teu ritme.
```

**Novetats d'aquesta versió**: Primera versió.

---

## App Review information

**Sign-in required**: yes.

| Field | Value |
| --- | --- |
| User name | `app-review+clerk_test@cordel.tech` |
| Password | *(none: the account signs in with an email code, see the notes)* |
| Contact | Xavier Egea, support@cordel.tech |

The account is the member *Apple App Review* of the demo gym *cordel.tech gym 01* on pro, kept
apart from Google Play's reviewer (`play-review+clerk_test@cordel.tech`). It has **no password**
and must not be given one or deleted: its address is a Clerk test address, so the email code is
always `424242` and no email is sent. Its default payment method is cash, so no payment-gateway
prompt appears, and it must stay linked to its member (an unlinked account signs in and sees an
empty app). Paste the notes below as they are.

**Notes** (4000):

```
DEMO ACCOUNT
Cordel Fitness is the members' app of gyms that use the Cordel platform: a member is invited by their gym, so there is no public sign-up. Please use the demo member of our demo gym:
1. On the sign-in screen enter the email app-review+clerk_test@cordel.tech and tap Continue.
2. When asked for the verification code, enter 424242 (a fixed test code; no email is sent).

WHAT TO TRY
Home: the member's next bookings, plans, goals and training.
Calendar: book a class or a session and cancel it.
My Training and My Nutrition: the plans the gym's trainers assigned.
My Goals: add a reading and see the progress chart.
My Products: the member's plans and the products the gym offers.
Alerts: messages from the gym and booking reminders.

NATIVE FEATURES (guideline 4.2)
- Push notifications (APNs through Firebase Cloud Messaging): booking reminders two hours before a class, staff messages and waiting-list updates arrive as notifications, and tapping one opens the Alerts screen.
- Native sign-in: Sign in with Apple and Google sign-in use the system sheets, not a web redirect.
- Universal links: the invitation link a gym sends opens the app directly on the sign-in step.
- Pull to refresh, safe-area layout and the camera/photo picker for the profile picture.

PAYMENTS
The app sells nothing and has no in-app purchases. Membership fees are contracts between the member and their gym (a physical service, guideline 3.1.3(e)); when a gym asks a member to pay, the payment page is the gym's own payment provider.

ACCOUNT DELETION
Profile shows how to delete the account; the process is described at https://fitness.cordel.tech/en/privacy#delete-account
```

Keep the *NATIVE FEATURES* list true for the build under review: Sign in with Apple only once
`MOBILE_APPLE_SIGN_IN` / `APPLE_SIGN_IN` are on, push only once `GoogleService-Info.plist` and the
APNs key are in place (`docs/go-to-production.md` §6). A review that finds a feature listed and
missing is a rejection.

## App Privacy (privacy nutrition label) — draft to confirm

*Tracking*: **No** (no data is used to track across other companies' apps or sites; no ads, no
analytics SDK). Every type below is **linked to the user** and used for **App Functionality**
only.

| Data type | Collected | Why |
| --- | --- | --- |
| Contact Info → Name, Email Address, Phone Number | yes | The member's profile at their gym; sign-in |
| Health & Fitness → Fitness | yes | Training plans, exercise logs, goal readings |
| Health & Fitness → Health | confirm | Body measurements entered as goal readings (weight); declare if a gym records them |
| User Content → Photos | yes | Profile picture |
| Identifiers → User ID | yes | The account (Clerk) and the member id |
| Identifiers → Device ID | no | The push token is not a device identifier in Apple's sense; confirm in the questionnaire |
| Purchases → Purchase History | yes | Plans and products the member holds at the gym |
| Financial Info → Payment Info | no | Card data stays with the payment provider; the app stores none |
| Usage Data, Diagnostics, Location | no | Not collected |
