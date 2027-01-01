{bucket_private}/
└── gyms/
    └── {gym_id}-{sanitized_gym_name}/
        ├── invoices/
        │   ├── {number}-simplified-{not-paid|paid|partial-refund|refunded}.pdf     — S-2026-0003
        │   ├── {number}-rectifying-simplified-invoice.pdf                          — SR-2026-0001
        │   ├── {number}-full-{not-paid|paid|partial-refund|refunded}.pdf           — F-2026-0001
        │   └── {number}-rectifying-full-invoice.pdf                                — FR-2026-0001
        │
        └── receipts/                                         
            ├── {number}-receipt[-partial-refund|-refunded].pdf                     — R-2026-0003
            └── {number}-refund-receipt.pdf                                         — RR-2026-0001

{bucket}/
├── cordel/
│   ├── meals/                                                       — #3328, Base Meals
│   │   ├── {meal_id}-{meal_slug}.webp                              — 1080 × 1080 px
│   │   └── {meal_id}-{meal_slug}-thumbnail.webp                    — 256 × 256 px
│   │
│   ├── nutrition/
│   │   ├── {food_id}-{food_slug}.webp                              — 1080 × 1080 px
│   │   └── {food_id}-{food_slug}-thumbnail.webp                    — 256 × 256 px
│   │
│   ├── payment_method/
│   │   ├── {payment_method_id}-{payment_method_slug}.webp                              — 1080 × 1080 px
│   │   └── {payment_method_id}-{payment_method_slug}-thumbnail.webp                    — 256 × 256 px
│   │
│   ├── products/
│   │   ├── {product_id}-{product_name}.webp                              — 1080 × 1080 px
│   │   └── {product_id}-{product_name}-thumbnail.webp                    — 256 × 256 px
│   │
│   ├── professional_services/
│   │   ├── {professional_service_id}-{professional_service_slug}.webp                              — 1080 × 1080 px
│   │   └── {professional_service_id}-{professional_service_slug}-thumbnail.webp                    — 256 × 256 px
│   │
│   ├── spaces/
│   │   ├── {space_id}-{space_name}.webp                              — 1080 × 1080 px
│   │   └── {space_id}-{space_name}-thumbnail.webp                    — 256 × 256 px
│   ├── staff/
│   │   ├── {staff_id}-{staff_name}.webp                              — 1080 × 1080 px
│   │   └── {staff_id}-{staff_name}-thumbnail.webp                    — 256 × 256 px
│   │
│   ├── centers/
│   │   ├── {center_id}-{center_name}.webp                              — 1080 × 1080 px
│   │   └── {center_id}-{center_name}-thumbnail.webp                    — 256 × 256 px
│   │
│   ├── goals/
│   │   ├── {goal_id}-{goal_slug}.webp                              — 1080 × 1080 px
│   │   └── {goal_id}-{goal_slug}-thumbnail.webp                    — 256 × 256 px
│   │
│   ├── nutrition_goals/
│   │   ├── {nutrition_goal_id}-{nutrition_goal_slug}.webp                              — 1080 × 1080 px
│   │   └── {nutrition_goal_id}-{nutrition_goal_slug}-thumbnail.webp                    — 256 × 256 px
│   │
│   ├── muscles/
│   │   └── images/
│   │       ├── {muscle_slug}-male.webp                              — 1080 × 1080 px
│   │       ├── {muscle_slug}-male-thumbnail.webp                    — 256 × 256 px
│   │       ├── {muscle_slug}-female.webp                            — 1080 × 1080 px
│   │       └── {muscle_slug}-female-thumbnail.webp                  — 256 × 256 px
│   │
│   ├── exercises/
│   │   ├── images/
│   │   │   ├── {exercise_id}-{exercise_slug}-male.webp                          — 1080 × 1080 px
│   │   │   ├── {exercise_id}-{exercise_slug}-male-thumbnail.webp                — 256 × 256 px
│   │   │   ├── {exercise_id}-{exercise_slug}-female.webp                        — 1080 × 1080 px
│   │   │   └── {exercise_id}-{exercise_slug}-female-thumbnail.webp              — 256 × 256 px
│   │   │
│   │   └── videos/
│   │       ├── {exercise_id}-{exercise_slug}-male.mp4                    — video
│   │       ├── {exercise_id}-{exercise_slug}-male.webp                   — 1080 x 1080        
│   │       ├── {exercise_id}-{exercise_slug}-male-thumbnail.webp         — 256 x 256        
│   │       ├── {exercise_id}-{exercise_slug}-female.webp                 — 1080 x 1080        
│   │       ├── {exercise_id}-{exercise_slug}-female-thumbnail.webp       — 256 x 256        
│   │       └── {exercise_id}-{exercise_slug}-female.mp4                  — vídeo
│   │
│   └── themes/
│       └── {theme_id}-{theme_slug}/
│           ├── logo/
│           │   └── logo.{extension}                                       — logo del theme
│           │
│           └── members_app/
│               ├── training.png                                           — 1080 × 1080 px
│               ├── nutrition.png                                          — 1080 × 1080 px
│               ├── calendar.png                                           — 1080 × 1080 px
│               ├── bookings.png                                           — 1080 × 1080 px
│               ├── background.png                                         — 1080 × 1080 px
│               ├── goals.png                                              — 1080 × 1080 px
│               ├── bookings.png                                           — 1080 × 1080 px                                        
│               └── products.png                                           — 1080 × 1080 px
│
└── gyms/
    └── {gym_id}-{sanitized_gym_name}/
        ├── nutrition
        │   ├── {food_id}-{food_slug}.webp                                    — 1080 × 1080 px
        │   └── {food_id}-{food_slug}-thumbnail.webp                          — 256 × 256 px
        │        
        ├── staff
        │   ├── {staff_id}-{random_token}.webp                                — 1080 × 1080 px
        │   └── {staff_id}-{random_token}-thumbnail.webp                      — 256 × 256 px        
        │        
        ├── center
        │   ├── {center_id}-{center_name}.webp                                  — 1080 × 1080 px
        │   └── {center_id}-{center_name}-thumbnail.webp                        — 256 × 256 px
        │        
        ├── spaces
        │   ├── {space_id}-{space_name}.webp                                  — 1080 × 1080 px
        │   └── {space_id}-{space_name}-thumbnail.webp                        — 256 × 256 px
        │        
        ├── products
        │   ├── {product_id}-{product_name}.webp                              — 1080 × 1080 px
        │   └── {product_id}-{product_name}-thumbnail.webp                    — 256 × 256 px
        │
        ├── professional_services/
        │   ├── {professional_service_id}-{professional_service_slug}.webp                              — 1080 × 1080 px
        │   └── {professional_service_id}-{professional_service_slug}-thumbnail.webp                    — 256 × 256 px
        │  
        ├── goals
        │   ├── {goal_id}-{goal_slug}.webp                                   — 1080 × 1080 px
        │   └── {goal_id}-{goal_slug}-thumbnail.webp                          — 256 × 256 px
        │        
        ├── nutrition_goals
        │   ├── {nutrition_goal_id}-{nutrition_goal_slug}.webp               — 1080 × 1080 px
        │   └── {nutrition_goal_id}-{nutrition_goal_slug}-thumbnail.webp      — 256 × 256 px      
        │        
        ├── activities
        │   ├── {activity_id}-{activity_name}.webp                            — 1080 × 1080 px
        │   └── {activity_id}-{activity_name}-thumbnail.webp                  — 256 × 256 px 
        │        
        ├── plans
        │   ├── {plan_id}-{plan_name}.webp                                    — 1080 × 1080 px
        │   └── {plan_id}-{plan_name}-thumbnail.webp                          — 256 × 256 px
        │        
        ├── promotions
        │   ├── {promotion_id}-{promotion_name}.webp                           — 1080 × 1080 px
        │   └── {promotion_id}-{promotion_name}-thumbnail.webp                 — 256 × 256 px        
        │        
        ├── calendar_events
        │   ├── {calendar_event_id}-{calendar_event_name}.webp                 — 1080 × 1080 px
        │   └── {calendar_event_id}-{calendar_event_name}-thumbnail.webp       — 256 × 256 px   
        │        
        ├── members
        │   ├── {member_id}-{random_token}.webp                               — 1080 × 1080 px
        │   └── {member_id}-{random_token}-thumbnail.webp                     — 256 × 256 px
        │       
        ├── exercises/
        │   ├── images/
        │   │   ├── {exercise_id}-{exercise_slug}-male.webp                    — 1080 × 1080 px        
        │   │   ├── {exercise_id}-{exercise_slug}-male-thumbnail.webp          — 256 × 256 px        
        │   │   ├── {exercise_id}-{exercise_slug}-female.webp                  — 1080 × 1080 px
        │   │   └── {exercise_id}-{exercise_slug}-female-thumbnail.webp        — 256 × 256 px
        │   │
        │   └── videos/
        │       ├── {exercise_id}-{exercise_slug}-male.mp4                    — video
        │       ├── {exercise_id}-{exercise_slug}-male.webp                   — 1080 x 1080        
        │       ├── {exercise_id}-{exercise_slug}-male-thumbnail.webp         — 256 x 256        
        │       ├── {exercise_id}-{exercise_slug}-female.webp                 — 1080 x 1080        
        │       ├── {exercise_id}-{exercise_slug}-female-thumbnail.webp       — 256 x 256        
        │       └── {exercise_id}-{exercise_slug}-female.mp4                  — vídeo
        │
        └── themes/
            └── {theme_id}-{theme_slug}/
                ├── logo/
                │   └── logo.{extension}                                   — logo del theme
                │
                └── members_app/
                    ├── training.png                                       — 1080 × 1080 px
                    ├── nutrition.png                                      — 1080 × 1080 px
                    ├── calendar.png                                       — 1080 × 1080 px
                    ├── bookings.png                                       — 1080 × 1080 px
                    ├── background.png                                     — 1080 × 1080 px
                    ├── goals.png                                          — 1080 × 1080 px                    
                    ├── bookings.png                                       — 1080 × 1080 px                                        
                    └── products.png                                       — 1080 × 1080 px

---

## What the application creates, and what it does not (#1035)

**Stages 1 and 2 (shipped).** `POST /platform/gyms/:id/storage/initialize`
("Initialize Cloudflare Bucket") writes the **gym** tree only, lowercase, as
zero-byte folder markers: `nutrition/`, `exercises/`, `exercises/images/`,
`exercises/videos/`, `themes/`, since stage 2 `goals/` and since #1374 `members/`.
Every name comes from one constant — `NUTRITION_STORAGE_FOLDER`,
`EXERCISE_STORAGE_FOLDER` and its two leaves, `THEMES_FOLDER`, `GOALS_FOLDER` and
`MEMBERS_FOLDER`, all in `api/src/infra/storage.ts` — which the key builders in
`domain/baseNutritionImages.ts`, `domain/exerciseImages.ts`,
`domain/exerciseVideos.ts`, `domain/themeFolders.ts`, `domain/nutritionGoalImages.ts`
and `domain/memberImages.ts` re-export, so a marker can never disagree with the keys
written into it. `goals/` is appended last, so a gym's existing markers
keep the order they were written in, and a gym initialized before stage 2 gets the
folder by re-running the action — cosmetic, since R2 has no directories and an
upload stores its object under the prefix either way.

A food's image is `nutrition/<food_id>-<food_slug>.webp` (the food's persisted slug since #3350, so a rename never moves it; an image stored earlier under `<food_id>-<food_name>` keeps rendering and moves when replaced) (1080 × 1080) plus `…-thumbnail.webp` (256 × 256) on both sides, made by the server (#1562):
`POST /nutrition-library/:id/image` for a gym's own food and
`POST /platform/nutrition-library/:id/image` for a base one. The gym route keeps the
four image types the generic upload it replaced accepted (PNG, JPEG, WebP, GIF), so
its extension is the validated MIME type's rather than a fixed `.png`; a PNG upload
produces exactly the name above. The platform route is PNG, 512×512, with an alpha
channel.

**`cordel/` is yours.** Bucket initialization has never created it and must not: the
platform tree above is created by hand in the Cloudflare console. Nothing breaks
before it exists — R2 has no directories, and each platform upload route writes its
own markers on first use.

**`goals/` holds a Personal Goal's image**, the Nutrition Goal's pipeline (#1623)
one folder over (#1722 replaced the PNG-only implementation):
`{gym prefix}/goals/{personal_goal_id}-{personal_goal_slug}.webp` (1080 × 1080)
plus `…-thumbnail.webp` (256 × 256), written by `POST /personal-goals/:id/image`,
and `cordel/goals/…` written by `POST /platform/personal-goals/:id/image`
(superadmin) for a System goal (`personal_goals.gym_id IS NULL`). The columns are
`personal_goals.image_url` (migration 225) and `image_thumbnail_url` (migration
293); the ownership of the *row* decides which root the keys hang off, and
`api/src/domain/nutritionGoalImages.ts` (with `GOAL_IMAGE_FOLDERS`) is the one place
that builds them for both goal kinds. The server makes both files from one uploaded
original (`processMemberImage()`), the key comes from the row's own id and name,
and a rename moves both objects (best-effort; a pre-#1722 `.png` master keeps its
key). A replacement sweeps only what belongs to the side doing it — a gym never
deletes a `cordel/` object and the platform never deletes a gym's — which includes a
pre-#1722 PNG in the same folder. A Nutrition Goal's image is the same shape under
`nutrition_goals/`.

`goals/` is the first-level folder that proves #826's rule rather than bending it:
stage 1 deliberately left it out because nothing wrote a Personal Goal image, and it
arrived with its writer.

**`members/` holds a Member's profile image** (#1374, reshaped by #1449):
`{gym prefix}/members/{member_id}-{initials}-{uuid}.webp` (1080 × 1080) and
`{member_id}-{initials}-thumbnail-{uuid}.webp` (256 × 256), written by `POST /members/:id/image` (staff,
MEMBERS write) and by the member's own `POST /me/profile/image`, cleared by their
`DELETE` counterparts — all four through one module,
`api/src/api/member-image-storage.ts`. The client sends **one** picture as it is
(JPEG, PNG, WebP or GIF, up to `MEMBER_IMAGE_MAX_MB`); the **server** applies its
orientation, centre-crops to a square and encodes both WebP files in memory
(`api/src/domain/memberImageProcessing.ts`), so nothing is written to disk and no
browser-side processing exists. Both objects are uploaded before the row moves and
two columns hold them — `members.image_url` and `members.image_thumbnail_url` — set
in one `UPDATE`. `api/src/domain/memberImages.ts` is the one place the keys are
built. The UUID is new for every upload and shared by the pair, and the initials are at
most two letters of the First Name and two of the Last Name, `18-OsSe-{uuid}.webp`
(#4782): the address never carries the full name. A replacement or a
removal deletes the previous objects, after the row has moved, and a **rename** moves
nothing. `staff/` uses `{staff_id}-{token}`, 32 random hexadecimal characters and no
initials (`api/src/domain/staffImages.ts`). Photos stored under an earlier format are moved by every API deploy
(`photos:migrate-keys`, #4842). Gym root only: there is no
`cordel/members/`. A soft-deleted Member keeps the objects (Members have a Recycle
Bin restore).
`members/` is appended last to the gym's
first-level markers, with its writer, exactly as `goals/` was — and it is not the
`Members/` #826 removed, which held nothing.

**`plans/` holds a Membership Plan's image** (#1514):
`{gym prefix}/plans/{plan_id}-{plan_name}.webp` (1080 × 1080) and `…-thumbnail.webp`
(256 × 256), written by `POST /membership-plans/:id/image` (admin) and cleared by its
`DELETE`, over `api/src/api/plan-image-storage.ts`. The pipeline is the Member photo's
(one picture sent as it is, the server crops and encodes both WebP files in memory,
both objects uploaded before `membership_plans.image_url` / `image_thumbnail_url` move
in one `UPDATE`); `api/src/domain/planImages.ts` builds the keys and decides what a gym
may delete, and `PUT /membership-plans/:id` moves the objects on a rename
(copy, re-point, delete). Gym root only (no `cordel/plans/`); appended last to the
gym's first-level markers with its writer.

**`promotions/` holds a Promotion's image** (#1711):
`{gym prefix}/promotions/{promotion_id}-{promotion_name}.webp` (1080 × 1080) and
`…-thumbnail.webp` (256 × 256), written by `POST /promotions/:id/image` (admin) and
cleared by its `DELETE`, over `api/src/api/promotion-image-storage.ts`; the pipeline,
the rename move and the delete rule are the Plan image's. Gym root only; appended
last to the gym's first-level markers with its writer.

**`muscles/images/` holds a muscle's two images** (#1368 stage 3, #1412, #1413; keyed by the slug since #3350 stage 4):
`cordel/muscles/images/{muscle_slug}-{male|female}.webp` (1080 × 1080) and
`…-thumbnail.webp` (256 × 256), written only by `POST /platform/muscles/:id/image/:sex`
and cleared by its `DELETE`. The client sends **one** picture as it is (JPEG, PNG,
WebP or GIF, up to `MUSCLE_IMAGE_MAX_MB`); the **server** centre-crops it to a
1080 × 1080 square without distortion (since the #1527 follow-up; before it the
picture was contained with transparent padding) and encodes both WebP files in
memory (`api/src/domain/muscleImageProcessing.ts`), so no dimension is required of
the upload and no browser-side processing exists. A rename of the muscle moves the
objects (copy, re-point, delete).

**The `members_app/` slot names above are the target, not the code.** The seven slots
`MEMBER_IMAGE_SLOTS` (`api/src/domain/themeMemberImages.ts`) and the
`chk_theme_member_images_slot` CHECK accept are still `training`, `nutrition`,
`calendar`, `bookings`, `background`, `membership`, `personal_goals` (#1038) and `next_bookings` (#1158, the dashboard's My Next Bookings card, beside and never over `bookings.png`), so
`goals.png` and `products_services.png` are two renames nobody has ticketed yet — a
slot name is a stored object key, so changing one is a migration plus a sweep, not a
line in this file.

**Nothing moved.** Objects stored under the pre-#1035 names — `Nutrition/`,
`Nutrition/Images/<uuid>.<ext>`, `Exercises/Images/`, `Exercises/Videos/`,
`cordel/Nutrition/` — still render, because every URL is derived from the key its row
holds, and in R2 a case difference is a different key rather than a rename. Replacing
that asset is what lands it on the new name; the bulk sweep is a production step, in
`docs/go-to-production.md`.

## Exercise gender media (#1420)

Stage 1 stores only the master reference per file in `exercises.image_male_url`, `image_female_url`, `video_male_url` and `video_female_url` (migration 276). The thumbnail of an image (`-thumbnail.webp` beside the master) and a video's preview and preview thumbnail (`.webp` and `-thumbnail.webp` beside the `.mp4`, always under `videos/`) are derived from the stored URL; no thumbnail column exists. The legacy `image_url`, `image_thumbnail_url`, `video_url` and `video_thumbnail_url` stay until the last stage moves every consumer and drops them.

Since stage 2 the **server** makes the WebP files, through `POST`/`DELETE /exercises/:id/(image|video)/:gender` and the `/platform/exercises` mirror (one factory, `api/src/api/exercise-gender-media.ts`):

- **An image upload** sends one picture as it is (JPEG, PNG, WebP or GIF, up to `EXERCISE_IMAGE_MAX_MB`, default 10, clamped at 25) as `{ image }`, base64 in a JSON body. `api/src/domain/exerciseImageProcessing.ts` (`sharp`, in memory) orients it, **contains** it whole in a 1080 × 1080 canvas with transparent padding — never stretched, never cropped; this is deliberately not the Member photo's centre-crop — encodes the master and makes the 256 × 256 thumbnail **from that master**, and verifies both are WebP of exactly that size before anything is uploaded. The input is judged from its decoded bytes, never from `Content-Type` or a file name.
- **A video upload** sends `{ video, frame }`: the MP4 (validated from its bytes, `EXERCISE_VIDEO_MAX_MB`) and one frame the browser captured from it, because `sharp` cannot decode MP4 and no `ffmpeg` is installed. The frame is processed exactly like an image upload and stored as the video's preview and preview thumbnail under `videos/`; it never touches an image column. A request with no frame is a 400.
- **Nothing is uploaded or written until every file is valid**; a failed upload removes only the objects it created, and the row takes its column in one `UPDATE`.
- **Uploads are rate limited per signed-in person** (`EXERCISE_MEDIA_UPLOAD_RATE_LIMIT_MAX`, default 30 per 15 minutes, on top of the global budget) and decoding is bounded process-wide (`api/src/domain/imageProcessingSlot.ts`, shared with the Member photo).

**Keys name the slug (#3350 stage 1).** `{exercise_slug}` is the exercise's persisted slug (`base_exercises.slug` / `exercises.slug`, #2951 stage 2), never its display or translated name, so a rename moves no object. Media stored before #3350 under `{exercise_id}-{exercise_name}-…` keeps rendering from its stored URL; replacing that image or video uploads it under the slug key and the route's sweep then deletes the name-keyed objects (only the gym's or the platform's own, and only when no other exercise references them). Nothing is migrated in bulk.

**Legacy media (#1420, last stage).** The pre-#1420 exercise objects (`<id>-<name>.png`, `…-thumbnail.png`, the MP4 with its 512 PNG poster, and anything under the pre-#1035 `Exercises/Images/` / `Exercises/Videos/` folders) are not carried over: migration 277 dropped the columns that pointed at them and `npm run exercises:purge-legacy-media` removes the objects by key (a dry run unless `--execute`; the *Purge legacy exercise media* workflow runs it on the VPS). Only the `-male` / `-female` WebP and MP4 names above are valid in an exercise media folder.

**Which keys name a slug (#3350).** An item that has a persisted slug is keyed by it, never by its display or translated name, so a rename moves no object: Exercises (`{exercise_slug}`, stage 1), Nutrition Library foods (`{food_slug}`, stage 2), Professional Services, Base Payment Methods, Personal and Nutrition Goals (stage 3), muscles (`{muscle_slug}` = `muscles.slug`, the snake_case link key, stage 4) and Base Meals. An image stored earlier under a name key keeps rendering from its stored URL and is swept when that image is replaced; nothing is migrated in bulk. The entities whose rows carry **no** slug (Products and Base Products, Spaces, Staff, Centres, Activities, Membership Plans, Promotions, Calendar Events, Members, Themes) keep their `{item_name}` keys and the rename move each one already does, because #3350 §2 forbids inventing a slug or silently falling back to the name; they move to slugs only when a ticket gives them one.
