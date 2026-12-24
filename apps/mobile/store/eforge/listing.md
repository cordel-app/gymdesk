# Store listings — EFORGE Training Club (`es.eforge.app`)

**Draft, to be approved by EFORGE before it is published** (#4630). The text for both stores, in
the three languages of the Members App. It names only what the app does for any gym; prices,
schedules and guarantees stay on eforge.es, because they change without an app release.
Check the character limits of both stores with
`node apps/mobile/store/app-store/check-lengths.mjs ../eforge/listing.md`.

| Field | Value |
| --- | --- |
| Name under the icon | EFORGE (`profiles/eforge.json`) |
| Default language | Spanish (Spain); add Catalan and English |
| Category | Health & Fitness (App Store: secondary Lifestyle) |
| Price | Free, no in-app purchases |
| Availability | Spain |
| Website, support and marketing URL | https://eforge.es/ |
| Support email | support@cordel.tech, as Cordel Fitness (public on Google Play): Cordel supports the app |
| Privacy Policy URL | https://fitness.cordel.tech/es/privacy (ca: `/ca/privacy`, en: `/en/privacy`) |
| Account deletion URL | https://fitness.cordel.tech/es/privacy#delete-account |
| Copyright | **Pending: EFORGE's legal name** |
| Ads | No |
| Age rating | Answer the questionnaires as for Cordel Fitness (no objectionable content) |

---

## Spanish (Spain) — `es-ES`

**Name**: EFORGE Training Club

**Subtitle**: Entreno, reservas y nutrición

**Short description**: Reserva tus sesiones y sigue tu entrenamiento y nutrición en EFORGE.

**Promotional text**:
EFORGE en tu bolsillo: reserva tus sesiones, sigue tu plan de entrenamiento y de nutrición, y tus objetivos.

**Keywords**:
gimnasio,fitness,entrenador personal,dúo,grupo,reservas,sesiones,rutina,progreso,objetivos,Terrassa

**Description**:

```
La app de los miembros de EFORGE Training Club, en Terrassa.

Reserva tus sesiones, consulta el plan que te ha preparado tu entrenador y sigue tu evolución, todo en un solo lugar.

Con la app de EFORGE podrás:

* Consultar tus rutinas y planes de entrenamiento, y registrar tus series.
* Reservar y cancelar sesiones desde el calendario.
* Ver tus planes de nutrición.
* Definir objetivos y seguir tu progreso.
* Consultar tus planes y productos.
* Recibir avisos de tu gimnasio y recordatorios de tus reservas.

Para entrar necesitas ser miembro de EFORGE Training Club: el gimnasio te da de alta y te envía la invitación. Si todavía no lo eres, encontrarás toda la información en eforge.es.
```

**What's New**: Primera versión.

---

## Catalan — `ca`

**Name**: EFORGE Training Club

**Subtitle**: Entrena, reserva i nutrició

**Short description**: Reserva les teves sessions i segueix l'entrenament i la nutrició a EFORGE.

**Promotional text**:
EFORGE a la butxaca: reserva les teves sessions, segueix el teu pla d'entrenament i de nutrició, i els teus objectius.

**Keywords**:
gimnàs,fitness,entrenador personal,duo,grup,reserves,sessions,rutina,progrés,objectius,Terrassa

**Description**:

```
L'app dels membres d'EFORGE Training Club, a Terrassa.

Reserva les teves sessions, consulta el pla que t'ha preparat el teu entrenador i segueix la teva evolució, tot en un sol lloc.

Amb l'app d'EFORGE podràs:

* Consultar les teves rutines i plans d'entrenament, i registrar les teves sèries.
* Reservar i cancel·lar sessions des del calendari.
* Veure els teus plans de nutrició.
* Definir objectius i seguir el teu progrés.
* Consultar els teus plans i productes.
* Rebre avisos del teu gimnàs i recordatoris de les teves reserves.

Per entrar-hi cal ser membre d'EFORGE Training Club: el gimnàs et dona d'alta i t'envia la invitació. Si encara no ho ets, trobaràs tota la informació a eforge.es.
```

**What's New**: Primera versió.

---

## English — `en-US`

**Name**: EFORGE Training Club

**Subtitle**: Training, bookings, nutrition

**Short description**: Book your sessions and follow your training and nutrition at EFORGE.

**Promotional text**:
EFORGE in your pocket: book your sessions, follow your training and nutrition plans, and track your goals.

**Keywords**:
gym,fitness,personal trainer,duo,group,booking,sessions,workout,progress,goals,Terrassa

**Description**:

```
The app for members of EFORGE Training Club, in Terrassa.

Book your sessions, check the plan your trainer prepared for you and follow your progress, all in one place.

With the EFORGE app you can:

* View your workout routines and training plans, and log your sets.
* Book and cancel sessions from the calendar.
* See your nutrition plans.
* Set goals and track your progress.
* Check your plans and products.
* Receive messages from your gym and reminders of your bookings.

To sign in you need to be a member of EFORGE Training Club: the gym registers you and sends you the invitation. If you are not a member yet, you will find everything at eforge.es.
```

**What's New**: First release.

---

## Reviewer access and notes (both stores)

The reviewer is the member *App Store Review (prueba)* of EFORGE's own gym on pro, created on
2026-12-25: `eforge-review+clerk_test@cordel.tech`, cash as default payment method, no plan. The
Cordel Fitness reviewers belong to the demo gym and cannot be reused: this app lets in nobody who
is not an EFORGE member (#4629, #4636). Never give it a plan that schedules charges. It appears in
EFORGE's member list. It has a training plan, a
nutrition plan and a goal, and its profile is complete (fictitious phone and ID), so the app does not
stop it at *Complete your profile*. It has **no membership plan, on purpose** (decided 2026-12-25):
nothing that creates a payment is added to a real gym. It cannot book either: both of EFORGE's
activities require sessions of a Professional Service and it holds none. An activity that names no
service is open to every member, so check this again if the gym adds one.

**How the reviewer signs in** (decided 2026-12-25): the fixed code `424242`, with Clerk's test mode
on in pro **only while a store is reviewing**. It is off today (`auth_config.test_mode` in
`https://clerk.cordel.tech/v1/environment`). Clerk highly discourages it in production: while it is
on, anyone who knows a `+clerk_test` address can sign in as it. The two Cordel Fitness reviewers
use the same code, so the same steps apply to a new version of that app. For each submission:

1. Check that no staff or superadmin account of pro has a `+clerk_test` address.
2. Turn test mode on (Clerk Dashboard, production instance, Settings).
3. Sign in with the code on the app being submitted, then submit it.
4. Turn test mode off as soon as the review ends, approved or rejected, and check it reads `false`.

Notes for the reviewer:

```
This is the members' app of one gym, EFORGE Training Club (Terrassa, Spain, https://eforge.es). It is published from the gym's own developer account. Members are registered by the gym, so there is no public sign-up.

DEMO ACCOUNT
1. On the sign-in screen enter the email eforge-review+clerk_test@cordel.tech and tap Continue.
2. When asked for the verification code, enter 424242 (a fixed test code; no email is sent).

WHAT TO TRY
Home: the member's next bookings, plans, goals and training.
Calendar: the gym's real sessions. Booking needs sessions bought from the gym, which this demo account does not have, so a booking is refused by design.
My Products: this is a real gym's live catalogue. Please do not complete a purchase: it would be a real charge.
My Training and My Nutrition: the plans the gym's trainers assigned.
My Goals: add a reading and see the progress chart.
Alerts: messages from the gym and booking reminders.

PAYMENTS
The app has no in-app purchases. What a member pays for is a physical service, training at the gym, and it is paid through the gym's own payment provider.

ACCOUNT DELETION
Profile > Delete my account. Also described at https://fitness.cordel.tech/en/privacy#delete-account
```

Add to the notes only native features that work in the build under review. On 2026-12-25 push and
Google sign-in are configured for Android but not tried on a phone, and on iPhone neither they nor
Sign in with Apple are set up for this app.

## Privacy forms

App Privacy (Apple) and Data safety (Google): the same answers as Cordel Fitness, since it is the
same Members App and the same providers. Apple's draft is in `../app-store/listing.md`; copy
Google's from Cordel Fitness's *Data safety* form in the Play Console.

## Still needed

- From EFORGE: approval of these texts and its legal name.
- From Cordel: everything below.
- **Screenshots**: a first set is in `screenshots/` (`app-store/` 1320 × 2868, `google-play/`
  1236 × 2196, since Play refuses a side over twice the other), in Spanish, taken on 2026-12-25 from the
  Members website at phone size, signed in as the reviewer. Compare them with the app on a phone
  before uploading: they have no status bar.
- **Google Play feature graphic**: `feature-graphic.png` (1024 × 500), the gym's emblem with its name
  in a plain typeface, because we do not have EFORGE's lettering. EFORGE has to approve it, or send
  its full logo.
