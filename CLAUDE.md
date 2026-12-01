# Spa Platform — Project Context for Claude Code

## What this is
A spa/wellness booking-and-shop platform. Requirements were derived from client
voice-note transcripts and locked in through a Q&A session — see
`docs/spa-platform-spec.md` for the full source-of-truth spec (data model,
module breakdown, and every decision that's been confirmed with the client).
Read that file before making architectural changes.

## Stack
- **Backend:** Node.js + Express + Prisma ORM
- **DB:** MySQL everywhere. `prisma/schema.prisma` is the MySQL schema (datasource `mysql`, `shadowDatabaseUrl`, `@db.Text` on the long-text fields incl. `Enquiry.message`) and is committed as-is; `prisma/migrations/` are MySQL migrations, `migration_lock.toml` says `mysql`. The old SQLite setup is retired (old migrations archived in `prisma/_archived-sqlite-migrations/`), so `prisma/dev.db` no longer works with the current client. Local dev needs a MySQL `DATABASE_URL` and `SHADOW_DATABASE_URL` in `.env`. **The rest of this section and the notes about SQLite-compatibility / production-only schema divergence below predate this change and are superseded: the VPS schema is no longer a diverging copy, and `schema.production-reference.prisma` is now just a historical reference.**
- **Production:** Hostinger **VPS** at `168.231.76.58`, app deployed to
  `/var/www/auramed-spa-platform` and kept alive via **PM2** as process
  `auramed` (`pm2 restart auramed` after a `git pull`). MySQL runs locally on
  the same VPS. This supersedes the earlier Hostinger Business/hPanel Node.js
  App Manager plan referenced in README's "Moving to MySQL" section — that
  section is now stale (no hPanel, no auto-managed restarts; PM2 does that
  here) and should be rewritten next time someone touches deploy docs.
  **Note:** the VPS's `prisma/schema.prisma` has its datasource block swapped
  to `provider = "mysql"` (plus a `shadowDatabaseUrl`, needed since the deploy
  flow runs `prisma migrate dev` directly on the server) — but only on the
  server itself, never committed here, so local dev keeps working against
  SQLite with zero setup. See `prisma/schema.production-reference.prisma` for
  an exact, documented copy of that block, so a VPS rebuild has a record to
  restore from instead of that config only ever existing as an untracked
  diff on the live server.
  **Also production-only:** `@db.Text` on seven fields — `Treatment.description`,
  `Treatment.historyOfProcedure`, `Treatment.patientRequirements`,
  `Product.description`, `Specialist.academicBackground`,
  `Specialist.workExperience`, `Booking.notes` — added directly on the VPS's
  live schema.prisma (same reasoning as the datasource swap: `@db.Text` is
  MySQL-only and would fail `prisma migrate dev` against local SQLite if
  committed). Fixes MySQL's default `VARCHAR(191)` silently rejecting/
  truncating anything past a short paragraph in these fields. See
  `prisma/schema.production-reference.prisma` for the reference copy —
  update that file whenever the VPS's real schema.prisma changes, so this
  divergence stays documented instead of existing only as an untracked
  server-side diff.
- **Auth:** JWT (`jsonwebtoken`) + bcrypt password hashing
- **Payments:** PayPal only (client decision — do not add Stripe)
- **Frontend:** merged into this repo under `public/` — 9 static HTML pages
  (index, treatments, procedure-1, shop, team, suzanne, before-and-after, who-we-are,
  contact, appointment) built premium-editorial style (Playfair Display +
  Inter, forest green/gold/cream palette). Served directly by Express via
  `express.static("public")`. `procedure-1.html` and `suzanne.html` are
  **templates** — one treatment and one specialist rendered statically; these
  become dynamic once wired to the API (not yet done, by design — content/
  design fixes come first).

### Frontend image handling
All images were originally pulled from external URLs (Unsplash stock photos +
the client's real specialist photos hosted on `auramed.wailamtech.com`) — this
was one of the client's explicit complaints. They've been localized:
- Every `<img src>` and CSS `url(...)` now points to `/images/gallery/...` (stock
  placeholders) or `/images/team/...` (real client-provided photos, renamed
  meaningfully, e.g. `evelyn-thorne.png`).
- The actual image *files* are not committed to git — `scripts/image-manifest.json`
  maps each local path back to its source URL, and `npm run images:download`
  fetches them all into place. Run this once after cloning (see README).
- If you add a new image anywhere, add its URL to `image-manifest.json` with a
  local path under `images/gallery/` or `images/team/`, reference the local
  path in the HTML, and re-run `npm run images:download` — don't hardcode a
  new external URL, that reintroduces the exact problem the client flagged.

### Frontend fixes already applied (from client transcript)
- Hero background overlay was washing out the image ("very faint" complaint) —
  gradient opacity reduced so the photo reads clearly.
- `who-we-are.html` had `--bg-sand` (the page background token) mistakenly set
  to a pink hex (`#f8cdf8`) instead of the off-white used on every other page
  — this was a copy-paste bug, not an intentional design choice. Fixed to
  match the rest of the site.
- "Numbers Don't Lie" homepage section now has a count-up animation
  (`public/js/counter.js`), triggered once via IntersectionObserver when the
  section scrolls into view.
- **Flag for the client/Gerald to review:** `index.html` reuses Dr. Evelyn
  Thorne's headshot (`evelyn-thorne.png`) as a background image in one
  section, unrelated to her profile. Likely a placeholder mistake — worth
  confirming before launch rather than silently changing it.
- Logo is still text-based (`AURAMED / Spa & Wellness`) — this is the
  placeholder per the client's own instruction ("use a placeholder" until she
  picks a final logo). No action needed until the real logo file arrives.

## Confirmed business rules — do not deviate from these without asking
1. **Booking is request-and-confirm, not a self-service calendar.** Client
   submits treatment + preferred date/time (no specialist chosen). Staff
   assigns a specialist and confirms/declines. Since 2026-12-01 the system
   proposes the specialist automatically (see "Automatic specialist assignment");
   staff can still change it, and confirming is always manual. Overlap with another booking
   for the same specialist is **flagged, not blocked** — staff decide.
2. On confirming a booking, staff choose **pay-now-to-confirm** or
   **confirm-now-pay-later**. Never assume payment happens before confirmation.
3. Client is notified of the outcome via **whichever channel they used to
   submit the request** (email/SMS/WhatsApp/app) — store `notificationChannel`
   per booking and use it, don't default to email.
4. **No guest booking or guest checkout (changed 2026-11-28, client's written
   spec).** Anyone who registers is a CLIENT. Booking and the shop cart require
   a logged-in client; bookings and orders always have a `memberId`. The
   name/email/phone columns on `Booking` (`guestName` etc.) remain as a snapshot
   of the account details at booking time, filled in by the server from the
   account, never from the request body. See "Clients, Members and Memberships".
5. **The cart belongs to the client** (`Order.memberId`). A leftover guest
   `cartToken` cookie cart is adopted into the account once on first cart use.
6. **Super Admin can view and delete clients, but cannot edit them.** This is
   intentional per the client — do not add a PUT/PATCH clients endpoint
   without explicit client sign-off. (A client edits their own name, email and
   phone at `PATCH /api/account/profile`.)
7. **Specialist photo is a required field.**
8. Treatment categories are a fixed enum: **Face, Skin, Body, Wellness.**
   Don't let admins free-type new categories.
9. Payment gateway is **PayPal only**.

## Roles
- `SUPER_ADMIN` — full CRUD on treatments/products/specialists/staff, view+delete
  clients, manages memberships and fees, sees all bookings/payments.
- `STAFF` — manages the booking queue (assign specialist, confirm/decline,
  send reminders, mark complete, reschedule once), no CRUD on catalog content.
- `SPECIALIST` — a specialist's own portal login (`AdminUser.role`, linked by
  `AdminUser.specialistId`). Sees only My Schedule, Sessions and Clients, scoped to
  their own bookings. See "Specialist portal, Sessions and reschedule once".
- `CLIENT` — anyone who self-registers (JWT role `CLIENT`; was `MEMBER`). Books,
  shops, sees own history. A **member** is a client with an active paid package
  (derived, never a stored flag).
- No guests: booking and cart need a client login (rules 4–5 above).

## Conventions
- Route files live in `src/routes/`, one file per resource, follow the pattern
  in `src/routes/treatments.js` (public GETs unguarded, mutations behind
  `requireAuth` + `requireRole(...)`).
- Prisma client is a singleton at `src/lib/prisma.js` — import that, don't
  instantiate `new PrismaClient()` elsewhere.
- Image/JSON-array fields (e.g. `Treatment.images`, `Member.healthConditions`)
  are stored as JSON strings in SQLite — `JSON.stringify`/`JSON.parse` at the
  route boundary, not in the schema.
- Uploaded images go to `/uploads` (served statically) — matches the client's
  requirement that images come from a local folder, not external URLs.
- `src/index.js` requires `express-async-errors` before the route files load.
  That's why route handlers can be plain `async` with no try/catch — a rejected
  promise goes to the error handler at the bottom of `index.js` instead of
  crashing the process. Don't remove that require, and don't add per-route
  try/catch just for this.
- Literal path segments must be registered **before** `/:id` in the same router,
  or they get matched as an id — e.g. `/admin/all` in `treatments.js` and
  `/cart` in `products.js`.

## What NOT to do
- Don't add Stripe or another payment gateway — PayPal only, confirmed.
- Don't build a slot/calendar-availability UI — this is a request queue.
- Don't add a member-edit endpoint for Super Admin.
- Don't rebuild the frontend framework — this repo is API-only.

## Admin dashboard (public/admin/)
Vanilla JS/HTML admin panel, same static-file approach as the rest of the site —
no framework. Served by Express alongside everything else in `public/`.
- `login.html` → posts to `/api/admin/login`, stores JWT + role in `localStorage`.
- `dashboard.html`, `treatments.html`, `specialists.html`, `products.html`,
  `staff.html`, `bookings.html`, `members.html`, `payments.html`.
- `admin.js` — shared auth guard (`AdminAuth.requireAuth(["SUPER_ADMIN"])`),
  a `fetch` wrapper that attaches the JWT and redirects to login on 401, and
  a `renderSidebar()` that filters nav links by role. Every protected page
  calls both at the top, before rendering anything else.
- Role gating in the UI mirrors the API: `STAFF` only sees Booking Queue;
  everything else (catalog CRUD, members, payments) is `SUPER_ADMIN`-only —
  don't add sidebar links or pages that expose more than the role's API access.
- Two backend gaps this UI needed, now closed: `GET /api/treatments/admin/all`
  (drafts + published, for the admin list) and `GET /api/bookings` (full
  history, not just the pending queue) — both added to their route files.
- Also closed while building this: server-side validation of `category`
  (treatments) and `weightUnit` (products) against the fixed value lists,
  since converting Prisma enums to `String` for SQLite removed DB-level
  enforcement — see the `VALID_CATEGORIES`/`VALID_WEIGHT_UNITS` constants at
  the top of `treatments.js`/`products.js`. Keep these in sync with the
  commented-out enum blocks in `schema.prisma`.
- **Image upload is now built.** `POST /api/uploads` (`src/routes/uploads.js`,
  SUPER_ADMIN-only) takes a single `multipart/form-data` file under field
  `image` (JPEG/PNG/WebP, 5MB max via `multer`), saves it to `/uploads` under
  a generated unguessable filename, and returns `{ url }`. The Treatments,
  Products, and Specialists admin forms now use a real file-picker
  (`AdminAuth.uploadImage()` in `admin.js`) that uploads on save and stores
  the returned URL — this replaces the old plain-text "Image URL / path"
  input. Note: the upload's file extension comes from the client-supplied
  filename, not the validated MIME type, so it can diverge from the declared
  type — low risk since the endpoint is SUPER_ADMIN-only, but worth tightening
  (map MIME type → extension) if this is ever opened up to more roles.
  PayPal is still a stub — the Payments page just displays whatever's in the
  `Payment` table.
### Admin shell and dashboard redesign
- Every admin page shares `public/admin/admin-shell.css` (reference design: 240px sidebar, Inter) and the sidebar built by `AdminAuth.renderSidebar()` in `admin.js` (sections Overview / Bookings / Manage / Finance / Growth; the `NAV` array holds links, icons and role filtering). Schedule and Booking Queue count badges come from `GET /api/dashboard` (cached 60s in sessionStorage). Below 800px the sidebar collapses behind a menu button.
- `dashboard.html` loads only `admin-shell.css` (body class `dash`); the generic reference rules (.card, .btn, table, .badge) are scoped under `.dash` so other pages keep their own styles.
- `GET /api/dashboard` (`src/routes/dashboard.js`, SUPER_ADMIN + STAFF, read-only). "Today / this week / this month" use America/Chicago (`src/lib/clinicTime.js`). STAFF responses contain no payment or revenue data; members are reduced to a display name. Members card = total registered members, trend = sign-ups this week vs last. Revenue is bucketed by `Payment.createdAt` for PAID payments; switch to a real paid-at date when PayPal checkout is built.

## Frontend ↔ API wiring status
- **Wired to the API:** `treatments.html`, `shop.html`, `team.html` — these
  three list pages now fetch from `GET /api/treatments`, `/api/products`,
  `/api/specialists` respectively (see `public/js/render-{treatments,shop,team}.js`)
  and show an empty state ("check back soon") until content is added via the
  admin dashboard. **This replaced real hand-written sample content that was
  previously hardcoded** (actual specialist bios, treatment descriptions) —
  that content needs re-entering through the admin panel if it should stay live.
- **Real per-treatment detail pages now exist** at
  `treatment-detail.html?id=<treatmentId>` (fetches `GET /api/treatments/:id`
  directly) — this replaces the old static `procedure-1.html`, which every
  "View Treatment" link pointed to regardless of which treatment was
  clicked, showing the same generic content every time.
  `treatments.html`'s "View Treatment" and "Book Appointment" links
  (`public/js/render-treatments.js`) now pass the actual treatment id to
  `treatment-detail.html` and `appointment.html` respectively.
  `appointment.html?treatmentId=<id>` now respects that pre-selected
  treatment (`public/js/render-appointment.js` checks the URL param before
  falling back to "pick the first treatment in the list", preserving
  direct-visit behavior for anyone landing on the page with no param).
  `procedure-1.html` itself is unused now, not deleted — left in place in
  case it's wanted as a design reference, worth a cleanup pass eventually.
- **Real per-specialist detail pages now exist** at
  `specialist-detail.html?id=<specialistId>` (fetches `GET /api/specialists/:id`
  directly, which already included `treatments` — no backend change needed)
  — replaces the old static `suzanne.html`, which every specialist name link
  pointed to regardless of who was clicked. `suzanne.html` itself is unused
  now, not deleted, same as `procedure-1.html` above.
  `render-team.js`'s specialist cards now link to
  `specialist-detail.html?id=<id>` and truncate `academicBackground`/
  `workExperience` on the card (60/140 chars) so a long bio (now possible
  since `TEXT_LENGTH_FIX.md` expanded those fields) doesn't blow out every
  card on the listing — the detail page always shows the full untruncated
  text.
  **Note:** `suzanne.html`'s original bespoke marketing sections (a "Pathway
  Architecture" framework, day-by-day patient timelines, long narrative
  bios) still don't map onto the current schema — `specialist-detail.html`
  covers photo/academic background/experience/treatments offered, not that
  richer layout. Adding it back needs a content decision first (new schema
  fields, or accept losing it), same reasoning as the dropped fields below.
- **Real per-product detail pages now exist** at
  `product-detail.html?id=<productId>` (fetches `GET /api/products/:id`
  directly — already existed, no backend change needed) — replaces the old
  "View Details" link on `shop.html`, which was a literal dead `href="#"`
  (clicked and did nothing at all, not even a wrong page).
  `render-shop.js`'s "View Details" link now passes the actual product id;
  the detail page shows the product's full description/price/volume and a
  working "Add to Cart" button using the same
  `POST /api/products/cart/add` endpoint the shop grid already calls.
- **Fields dropped in the transition** (present in the old static markup,
  not in the schema): treatment "Downtime", product "Skin Type", specialist
  short job title (e.g. "Chief Executive Officer" — using `workExperience`
  as the closest substitute for now). Add schema fields for these if the
  client wants them back rather than re-inventing them ad hoc per page.
- Admin forms for Treatments and Products (and Specialists' `photoUrl`) now
  upload a real image file via `POST /api/uploads` instead of taking a
  plain-text path/URL — see "Image upload is now built" above.
- Shop's "Add to Cart" calls `POST /api/products/cart/add` (login required; logged-out visitors are sent to log in
  and back). There is now a cart page and indicator: see "Content fixes" below.
- **Homepage (`index.html`) "Our Products" carousel** was also still fully
  hardcoded (missed in the first wiring pass, caught by Gerald) — now wired
  via `public/js/render-homepage-products.js`. This one's trickier than the
  list pages: it's an infinite-scroll CSS animation
  (`.carousel-track`/`@keyframes scroll`) that assumed exactly 5 unique
  products duplicated to 10. Both now read a `--card-count` CSS variable set
  by the script, so the loop math stays correct for any product count. Shows
  up to 8 featured products (full catalog stays on `shop.html`); hides the
  whole section entirely if there are zero products, rather than showing a
  broken/empty carousel.
- Homepage's **"Clinical Modalities" section (Face/Skin/Body/Wellness tiles)
  is intentionally NOT wired to the API** — these are the 4 fixed category
  tiles from the original client transcript, not individual database
  records. Their "Discover →" links now point to `treatments.html` (were
  dead `#` links before) but don't filter by category yet — `treatments.html`
  has no category-filter query param support built. Worth adding if the
  client wants clicking "Face" to actually pre-filter the list.
- **`appointment.html` was rebuilt, not just wired.** Two real problems, not
  one: (1) its treatment-selection cards had no `<label>` wrapping and no
  click handler at all — clicking anything except the pre-checked first card
  did nothing, which is the actual bug Gerald reported ("can't pick
  treatments"). (2) It also had a "Step 2: Assign Clinician" letting the
  *client* pick a specialist directly — this **directly contradicted the
  confirmed booking flow** (rule 1: staff assigns the specialist, not the
  client) and has been removed entirely, not just hidden. Steps renumbered
  accordingly (Treatment → Date/Time → Your Details).
  - Treatment cards now render from `GET /api/treatments` with a working
    click handler (`public/js/render-appointment.js`).
  - Date/time: the old fake hardcoded "available time slots" pills are gone
    — this is a request-and-confirm model with no real availability engine
    (see booking rules above), so it's now a plain date + time input. Copy
    on the page says explicitly "this is a request, not an instant booking."
  - Added the required `notificationChannel` selector (email/SMS/WhatsApp)
    — was missing entirely before, and the Booking model requires it.
  - Submits to `POST /api/bookings` as the logged-in client. The page sends
    logged-out visitors to `/account/login.html?redirect=<this page + query>`
    (so `?treatmentId=` survives), prefills name/email/phone read-only from the
    account, and the server takes those details from the account.
  - **Resolved:** the "Special Treatment Concerns / Medical Notes" textarea
    now actually goes somewhere. Added `Booking.notes` (nullable String) to
    the schema, the POST /api/bookings route accepts and stores it, the
    appointment form actually sends it (previously the field existed in the
    UI but nothing read its value), and it's now shown in the admin Booking
    Queue — highlighted in red with a ⚠ since it may contain allergy/medical
    information staff need before confirming, not just a nice-to-have. Full
    text is in a hover tooltip (`title` attr) since the table truncates long
    notes to 60 chars.
    **Requires a Prisma migration** (`npx prisma migrate dev`) since this
    adds a new column — don't skip that step when merging this update.

## Reviews & Referral Program
- **Review model** — one row per booking, created automatically when staff
  confirm a booking (`PATCH /api/bookings/:id/confirm`). Token-based, not
  login-based: the client's review link (`/leave-review.html?token=...`) is
  an unguessable token, matching how guest bookings already work — no
  account needed to leave a review. Staff copy/share the link manually from
  admin → Reviews (no auto-send yet). `isPublished` gates public display —
  staff approve each submitted review in admin → Reviews before it can show
  anywhere, protecting against bad-faith submissions. Public feed:
  `GET /api/reviews/public` (approved + rated only).
- **ReferralCode / Referral models** — logic unchanged by the client model
  (name+phone referrals will be specified separately; do not change it before
  then). Every booker (now always a logged-in client, email from the account)
  gets a code automatically on their first booking (`POST /api/bookings`) if they don't already have one. Entering
  someone else's code at booking time (`Booking.referredByCode`, optional)
  creates a `Referral` row with `rewardStatus: PENDING`, which flips to
  `EARNED` automatically when that referred booking is confirmed. **The 10%
  reward itself is applied manually by staff** — there is no automated
  discount/payment logic; staff look the referrer up in admin → Referrals by
  name/email/phone at their next visit and mark it `REDEEMED` by hand.
- Appointment form has an optional "Referral Code" field (Step 3); an
  invalid/mistyped code is silently ignored rather than blocking the booking.
- **Next step, not done in this delta:** the homepage testimonials section is
  still hardcoded — it's now a good candidate to wire to
  `GET /api/reviews/public`, same pattern as the other homepage content gaps
  (treatments/shop/team lists, homepage products carousel) found earlier.

## Member Accounts & Loyalty Points
- **Member registration/login now actually exist on the frontend** at
  `/account/register.html` and `/account/login.html` — the backend endpoints
  (now `/api/account/*`; `/api/members/*` kept as an alias) always existed,
  but nothing on the frontend used them until this delta. A logged-in member
  gets `/account/dashboard.html` (points balance + basic profile) via a
  separate `MemberAuth` session helper (`public/account/account.js`) — its
  own token/localStorage key, distinct from `AdminAuth`, since members and
  admin staff are different roles with different login pages.
- **Loyalty points belong to clients (the `Member` table holds every client).** Flat 10 points per confirmed booking
  (`POINTS_PER_VISIT` in `src/routes/loyalty.js`), awarded automatically in
  `PATCH /api/bookings/:id/confirm` alongside the existing referral-reward
  and review-creation logic.
  `Member.loyaltyPoints` is a denormalized running total; `LoyaltyTransaction`
  is the full audit ledger (positive = earned, negative = redeemed).
  **The discount itself is applied manually by staff** via admin →
  Loyalty Points (`POST /api/loyalty/:memberId/redeem`, requires a note) —
  no automated discount/payment logic, same pattern as referrals.
- **Superseded 2026-11-28: guest booking no longer exists.** Every booking has a
  `memberId`, so points are awarded on every confirmed booking.
- **Note:** registration intentionally has no profile-photo upload yet — the
  upload endpoint (`POST /api/uploads`) is Super-Admin-only, so members can't
  use it as-is. A member-accessible upload path is a reasonable small
  follow-up, not built here.
- **`/account/dashboard.html` now shows Upcoming Appointments.**
  `GET /api/members/me` was extended to include the member's bookings
  (`treatment`/`specialist` included) alongside their profile — one request
  loads everything the dashboard needs, rather than a second endpoint. It
  returns ALL bookings (any status, past and future); the dashboard filters
  client-side to future + not-`DECLINED`/`CANCELLED` for display, so the
  full history is already available for a "booking history" view later
  without another backend change.

## Enquiries
- **The Contact page form now actually submits somewhere.** It's existed
  since the original static build with no JS behind it at all
  (`action="#"`) — `public/js/render-contact.js` wires it to the new
  `POST /api/enquiries` (public, no auth — same reasoning as guest booking:
  anyone should be able to reach out). Real fields on that page: `#name`,
  `#email`, `#interest` (a "Treatment Focus" select), `#message` — there's
  no phone field. `interest` isn't a column on `Enquiry`; rather than
  silently dropping it, its selected label is folded into the submitted
  message text so staff still see it.
  Same NEW/RESPONDED pattern as other staff-facing queues — admin →
  Enquiries (`GET /api/enquiries`, `PATCH /api/enquiries/:id/status`, both
  roles) is a flat follow-up list, not a booking-shaped queue.
  `Enquiry.message` is `@db.Text` (migration `20261026190500_enquiry_message_text`),
  so long contact-form messages are stored in full.

## Staff Login & Daily Schedule
- **A Staff profile and an `AdminUser` login are separate things**, linked
  via `AdminUser.staffId`. A Staff profile can exist with no login (someone
  who doesn't need system access — e.g. a masseuse who never touches the
  admin panel); the reverse isn't possible — a login always *optionally*
  references a Staff profile, never required to. Logins are created via
  admin → Staff (Super Admin only): "Create Login" per staff row
  (`POST /api/admin/staff-accounts`), "Reset Password" once one exists
  (`PATCH /api/admin/staff-accounts/:id/reset-password`). The role-based
  login/sidebar filtering this relies on already existed at the
  infrastructure level (login page, JWT, `requireRole`) — what was missing
  was any way to actually *create* a STAFF-role account; this closes that
  gap, it doesn't add new auth machinery.
- **Daily Schedule** (admin → Schedule, `GET /api/schedule?date=YYYY-MM-DD`,
  both roles) is a per-specialist view of one day's bookings — a different
  shape from the Booking Queue, which is pending-request-first, not
  therapist/day. Includes bookings of any status except `CANCELLED`
  (`PENDING` assignments show too, tagged with a status badge, since a
  tentative plan still matters for the day) grouped under the specialist
  they're assigned to, plus a separate "Not Yet Assigned" section for
  same-day bookings with no specialist — each links back to the Booking
  Queue to assign one.

## Open items still pending client input (see spec §5)
- Shop checkout: there is still no order-placement or payment step, only a
  login-required cart. Needs a client decision before it is built.
- Whether members can self-cancel a booking, or must go through staff
- Logo, real photography assets, and the "Who We Are" page redesign direction
- **Staff "Remind Client" email + the review-request-email overhaul —
  deliberately deferred, not forgotten.** There is currently no mailer
  infrastructure in this codebase at all: no `src/lib/mailer.js`, no mail
  dependency in `package.json`, only placeholder `SMTP_*` vars in
  `.env.example`. Review links are still shared by staff copy/pasting
  manually (see Reviews & Referral Program above) — there's no auto-send
  anywhere to reuse. A patch instruction assumed this mailer already
  existed; it doesn't, so the "Remind Client" feature (booking reminder
  emails) was intentionally left out of that delta rather than building
  ad hoc mail infrastructure unreviewed. Revisit mailer setup (library,
  SMTP provider/credentials) and both features together, deliberately.

## Staff notification emails
- `src/lib/staffNotify.js`, sent through the same `sendEmail` (types `NEW_REQUEST_STAFF`, `BOOKING_ASSIGNED_SPECIALIST`, both in the Email Log filter). Individual sends, never CC/BCC, never block or fail the booking.
- `NEW_REQUEST_STAFF`: on `POST /api/bookings`, to every `AdminUser` with role SUPER_ADMIN or STAFF (there is no "active" flag on AdminUser), deduped by email. Fire-and-forget so intake stays fast.
- `BOOKING_ASSIGNED_SPECIALIST`: on a real PENDING -> CONFIRMED change, to `Specialist.email`. Specialists have no account link, so `Specialist.email` (nullable, migration `20261127200000_specialist_email`) is edited in admin → Specialists. Missing email or no specialist assigned logs SKIPPED with a reason.
- `Specialist.email` is staff-only: public `GET /api/specialists` and `/:id` strip it; the admin page reads `GET /api/specialists/admin/all` (Super Admin).
- Emails carry no customer phone, email or notes. Times use `centralStamp()` ("dd/mm/yyyy, h:mm AM/PM CT"). Link base is `ADMIN_SITE_URL` (default https://auramedspaandwellness.com).
- Tests: `npm test` (node:test, mocked prisma and fetch) in `test/`.

## Clients, Members and Memberships (added 2026-11-28)
Source: the client's written spec. Model rules:
- Anyone who registers is a **client** (the `Member` table and `memberId` columns keep
  their old names to avoid a risky rename; "Client" is the UI and API wording).
  Nobody books or shops without a client login. Registration returns a token, so
  the client carries straight on. `?redirect=` is honoured on login and register
  and only accepts same-site paths (`MemberAuth.safeRedirect`).
- A **member** is a client with a paid, unexpired package. **Never store "member"
  as a flag.** `src/lib/membership.js` derives state (`ACTIVE | PENDING | EXPIRED |
  NONE`) from `Membership.status/startsAt/expiresAt` and the clock at read time, so
  expiry is right even if no job runs. There is no scheduled job (an optional
  tidy-up only).
- Packages: `PREMIUM` and `VIP`, 1/3/6/12 months. Prices live in `MembershipFee`
  (USD, `Decimal(10,2)`, seeded by the migration: PREMIUM 25/40/105/180, VIP
  35/60/150/240) and are edited by Super Admin at admin > Membership Fees. Per-tier
  `privileges` text lives in `MembershipTier` (empty until the client supplies it);
  it is returned only by `GET /api/account/membership/plans` (logged-in clients) and
  the admin fees page, never by a public route.
- **Purchase** (`POST /api/account/membership/purchase`) always creates a `PENDING`
  `Membership` at today's price. Payment adapter (`src/lib/membershipPayment.js`):
  PayPal if `PAYPAL_CLIENT_ID` and `PAYPAL_CLIENT_SECRET` are set (order created at
  PayPal, browser returns to `/api/account/membership/paypal/return`, we capture and
  check status and amount before activating), otherwise MANUAL: the client is told the
  team will activate it after payment. The PayPal path is unit-tested with a mocked
  `fetch` only and has not been run against the PayPal sandbox.
- **Activation** (admin > Members > "Mark paid and activate", Super Admin and Staff): starts
  now; a renewal of the same tier while still running starts at the current expiry;
  after expiry, anything starts now. Buying or activating a *different* tier while one
  is still running is refused (409): let it end or cancel it first. This is our reading
  of the spec, to be confirmed with the client.
- **Corrections**: Extend (days or months, negative shortens) and Cancel, Super Admin
  only (Staff cannot), both need a note. Every change writes a `MembershipAudit` row (who, when, old
  and new status/tier/expiry) in the same transaction (`src/lib/membershipService.js`).
- **Admin panels**: *Clients* (`/api/clients`, Super Admin only, view and delete; delete
  is refused with 409 when the client has bookings, orders or a membership, because
  those relations are now required) and *Members* (`/api/memberships/members`: Super
  Admin and Staff). Staff see name, tier and dates, plus requests waiting for payment (name, package,
  price, no contact details) so they can mark them paid; Super Admin also sees email,
  phone and price on every row. `CLIENT_VIEW_ROLES` in
  `src/routes/clients.js` is the one place to widen client access (for example a
  future Specialist role).
- **Whitelisting**: client-facing and staff-facing responses go through
  `src/lib/clientFields.js`. Never return a raw `Member` (password hash, DOB, address,
  health data), `Membership` or `Booking` row. `GET /api/account/me` no longer returns
  the specialist's email (the old `/api/members/me` did, by including the whole row).
- `Member.membershipTier` (the old sign-up preference) is now nullable and unused; the
  register form no longer asks for it.
- Tests: `test/membership.test.js` (pure rules), `test/clientMember.test.js` (routes on a
  local port, in-memory prisma in `test/helpers/fakePrisma.js`, mocked `fetch`, no mail).
- Migration: `20261128090000_client_member_model`. It makes `Booking.memberId` and
  `Order.memberId` NOT NULL, so it fails if any row has a NULL there (MySQL stops at
  that statement, so check first, see the plan).

## Testing a live site without emailing real people
`MAIL_TEST_RECIPIENT` (see `.env.example`): when set, `sendEmail` sends every email to that one
address instead of the real recipient and prefixes the subject with `[TEST for <real address>]`.
Set it in the server `.env` only for the duration of a test, then remove it and restart.

## Specialist portal, Sessions and reschedule once (added 2026-11-29)
Source: the client's written spec.
- **Specialist logins.** `AdminUser.role = SPECIALIST`, `AdminUser.specialistId` (unique) links to
  `Specialist`; the specialist's `Specialist.email` is the login email (editing one updates the other,
  deleting the specialist deletes the login). Super Admin only, in admin > Specialists: Create login
  (initial password chosen by the admin, min 10 characters, bcrypt like every admin password),
  Reset password, Disable/Enable (`AdminUser.isActive`). `mustChangePassword` is true after create or
  reset: login returns it, the portal API answers 403 `PASSWORD_CHANGE_REQUIRED` until the specialist
  uses `POST /api/admin/change-password`. Passwords are never returned, logged or stored in the repo.
- **Forgot password** (all admin logins) on the admin login page: `POST /api/admin/forgot-password`
  always answers the same message, then (only for an active login) stores a SHA-256 hash of a random
  token in `PasswordResetToken` (expires in 60 minutes, single use, one per minute per login) and emails
  the link via `sendEmail` type `PASSWORD_RESET`. `POST /api/admin/reset-password` claims the token
  atomically and voids the person's other open links. The link is never logged.
- **Portal API** `/api/specialist-portal/*` (`src/routes/specialistPortal.js`). Guard
  `requireSpecialist` (`src/middleware/auth.js`) checks the database on every request (login active,
  password changed) and takes `specialistId` from the AdminUser row, never from the token or request.
  Every query is scoped `{ specialistId }`; another specialist's booking answers 404. Responses are
  whitelisted (no payments, no member payment details, no specialist emails). Specialist tokens get 403
  from every other admin endpoint (`requireRole` lists never include SPECIALIST).
- **Mark as Complete** (`src/lib/bookingActions.js`): a CONFIRMED booking whose start time (Central) has
  passed. Sets `status = COMPLETED`, `completedAt`, `completedById`, `completionNotes` (max 5000).
  Allowed for the assigned specialist, Staff and Super Admin (same time rule for all). A completed
  booking can never go back: confirm, decline and assign refuse or ignore COMPLETED bookings.
- **Sessions** (`src/lib/sessions.js`; admin `GET /api/sessions` for Super Admin and Staff, portal
  `GET /api/specialist-portal/sessions` scoped to the specialist; one page `admin/sessions.html`).
  Last 12 months by session time. Status shown: Upcoming (= CONFIRMED, flagged `overdue` once past),
  Completed, Pending, Declined, Cancelled. Filters (name, email, specialist, status), search, paging.
  Filtering is done in JavaScript after loading the 12-month window, which is fine at this clinic's volume.
  Each session carries `formStatus` (COMPLETED, PENDING or null), never answers; the pre-treatment form is described in the next section.
- **Reschedule once**: `Booking.rescheduleCount/rescheduledAt/originalDatetime`, audit in
  `BookingRescheduleLog` (role, actor, old, new). Who: Super Admin, Staff (`POST /api/bookings/:id/reschedule`),
  the assigned specialist (portal), the client for their own booking (`POST /api/account/bookings/:id/reschedule`).
  Only PENDING or CONFIRMED, still in the future, new time in the future, read as Central Time through
  `clinicLocalToUtc`. Second attempt: 409 with exactly "This client has already rescheduled once and cannot
  reschedule again." (atomic: two simultaneous requests cannot both win; failed attempts never use it up).
- **Double booking.** Before this work nothing prevented it: `PATCH /:id/assign` only *flagged* an exact
  same-time overlap and the business rule says staff decide. Reschedule is stricter: it refuses (409
  `SPECIALIST_BUSY`) if the assigned specialist has another PENDING or CONFIRMED booking overlapping the
  new time (start to start + treatment duration). Assign and confirm are unchanged (flag only).
- **Emails** (`src/lib/rescheduleNotify.js`, type `RESCHEDULED`): the customer (old and new time in Central),
  every Super Admin and Staff login except the person who made the change, and the assigned specialist unless
  they made it. Individual sends, never block the action, respect `EMAIL_ENABLED`; staff emails carry no
  phone, email or notes.
- Migration `20261129090000_specialist_portal` is additive only (new columns and tables, no data changes).
- Tests: `test/specialistPortal.test.js` (role isolation, whitelisting, complete rules, once-only reschedule,
  password reset expiry and single use, sessions).

## Pre-treatment questionnaires (added 2026-11-30)
HEALTH DATA. Treat every change here as security-sensitive.
- **Form builder** (admin > Treatments > "Questionnaire", Super Admin only; Staff, specialists and clients get 403):
  `src/routes/pretreatment.js`, `public/admin/form-builder.js`. Questions are `PreTreatmentQuestion` rows
  (position, prompt, type TEXT or CHOICE, `longText`, `choices` JSON, `allowMultiple`, `required`) plus
  `Treatment.formIntro`. Saving replaces the whole list (that is how add, edit, reorder and remove work).
  A treatment with no questions has no form and the booking page skips the step. Copy:
  `POST /api/pretreatment/treatments/:id/copy-from/:sourceId`. Limits live in `src/lib/questionnaire.js` (`LIMITS`).
- **Answers** are one `BookingQuestionnaire` per booking, keyed by `bookingId`, so a reschedule leaves them alone.
  `formSnapshot` is a copy of the questions as first answered; editing the form later never changes answers
  already given, and the client's later edits are validated against that snapshot. `consentText`/`consentAt`
  record the consent tick ("I confirm these answers are accurate to the best of my knowledge.", fixed wording).
  The privacy note under the form is `Setting` key `questionnaire.privacyNote` (default "Your answers are only
  seen by the clinic team involved in your care."), edited on the Treatments page.
- **Client**: booking page section "Pre-Treatment Questionnaire" (`public/js/questionnaire-ui.js`) after a
  treatment with a form is chosen; required answers and consent are checked on the page AND on the server
  (`POST /api/bookings` saves booking and answers in one transaction, so both or neither). My Account shows
  "Questionnaire pending" or a link to view and update (`/account/questionnaire.html`) until the booking is
  COMPLETED (also not after DECLINED or CANCELLED). Own bookings only; another client's is a 404.
- **Who may read answers**: the Super Admin (`GET /api/pretreatment/bookings/:id`) and the specialist assigned
  to that booking (`GET /api/specialist-portal/bookings/:id/questionnaire`, scoped to their specialistId, other
  specialists get 404), and the owning client. **Staff see only a status** (`formStatus` on the Booking Queue and
  Sessions). That is a decision awaiting the client's confirmation; to widen it, change the guard in
  `pretreatment.js` and `readForStaffRole`, nothing else.
- **Answers appear only in those single-booking endpoints.** Never add them to a list, the dashboard, Sessions,
  emails, `EmailLog`, logs or error messages. Validation errors name question ids only. Server errors go through
  `src/lib/safeLog.js` (`describeError`): Prisma and JSON-parse errors can contain the request data, so only the
  error name and code are logged for them (also applied to the global handler in `src/index.js`).
- **Access log** (`QuestionnaireAccessLog`, admin > Form Access Log, Super Admin only): every read by the Super
  Admin or a specialist is recorded (VIEW, or PRINT when the print page is opened), with who and when, no data
  and no foreign key (so it outlives a deleted booking). A client reading their own answers is not logged.
  The viewer only calls the API when a booking actually has answers, so empty bookings are not logged.
- **Print**: `public/admin/print-questionnaire.html?id=<bookingId>` (clinic name, client, treatment, appointment
  in Central Time with CT, each question and answer, consent line; the toolbar is hidden when printing).
- Public treatment endpoints strip `formIntro` (`publicTreatment` in `src/routes/treatments.js`); the intro and questions reach only logged-in clients and the admin.
- Decision (2026-11-30): answers are NOT encrypted at rest and there is no encryption env var; do not add one without being asked.
- Migration `20261130090000_pretreatment_forms` is additive only.
- Tests: `test/pretreatment.test.js` (every answer contains a marker, and tests assert it never appears in lists,
  emails, EmailLog, error responses or console output). The fake database in `test/helpers/fakePrisma.js` now
  rolls back interactive transactions.

## Automatic specialist assignment (added 2026-12-01)
Source: the client's spec. Logic in `src/lib/autoAssign.js` (`pickSpecialist`), called from `POST /api/bookings`.
- **Order of rules.** (1) Candidates: specialists linked to the treatment. (2) On duty: the whole appointment
  (start to start + treatment duration) fits inside the specialist's working hours for that Central Time weekday.
  (3) Free: no overlapping booking of theirs, ignoring DECLINED and CANCELLED (PENDING, CONFIRMED and COMPLETED
  block); back-to-back is free. (4) If several are free: avoid whoever did this client's most recent CONFIRMED or
  COMPLETED booking of the same treatment (unless they are the only one free), then the one with fewer
  non-declined, non-cancelled bookings that Central day, then the lowest id.
- **Nobody fits** (or anything fails): the booking is saved unassigned and PENDING, exactly as before, and the Booking
  Queue shows a red "No specialist available" badge (`noSpecialistAvailable` on `GET /api/bookings/pending`, true
  whenever there is no specialist). A booking is never confirmed automatically, and the specialist is still only
  emailed when staff confirm. Staff and Super Admin can change the specialist with the existing Assign action (it
  still only flags a clash, it does not block).
- **Working hours.** There was no duty setting before. `Specialist.workingHours` (JSON text, Central Time, keys
  mon..sun with `{start, end}` as "HH:mm"; a missing day means not working). `NULL` means the clinic's standard
  hours (`CLINIC_HOURS`: Tue to Thu 13:00 to 19:00, Fri 10:00 to 18:00). Super Admin edits them on admin >
  Specialists ("Edit hours", `PUT /api/specialists/:id/working-hours`, `{hours: null}` resets). Hours are internal:
  stripped from the public specialist endpoints with the email.
- Known limit: two requests arriving in the same instant could pick the same free specialist, because the check
  and the insert are not one atomic step. Staff would see it as a clash when confirming.
- Reschedule keeps its own, separate conflict check (PENDING or CONFIRMED only) and does not look at working hours.
- Migration `20261201090000_specialist_working_hours` adds one nullable column. Tests: `test/autoAssign.test.js`.

## Content fixes (added 2026-12-02)
- **Blog.** `BlogPost` (title, author, `imageUrl` from an admin upload, optional `excerpt`, `body`, `isPublished`,
  `publishedAt` = first publication). Public: `/blog.html` (photo, title, author, excerpt) and `/blog-post.html?id=`;
  `GET /api/blog` lists published articles WITHOUT bodies, `GET /api/blog/:id` returns one published article (a draft
  is a 404). Admin > Blog (Super Admin and Staff): add, edit, delete, publish/unpublish (`src/routes/blog.js`,
  `public/admin/blog.html`). A blank excerpt is made from the body at read time (`autoExcerpt`), so editing the body
  keeps it current. Formatting is plain-text marks (`## heading`, `- list`, `**bold**`, `*italic*`, `[text](url)`),
  escaped first and then converted by `public/js/blog-format.js`, which the server also loads
  (`src/lib/blogFormat.js`) so preview, public page and excerpts agree. Links allow only http(s) and /site paths.
  The menu and footer "Blog" links on every page point to `blog.html` (they were `#`).
- **Shared site chrome.** New pages (blog, cart, product detail) use `public/css/site-chrome.css` (copied from the shop
  page) and `public/js/site-chrome.js` (header and footer injected). **Superseded 2026-11-29: every page now uses the one shared header and footer, see "Site consistency".**
- **Products.** `PUT /api/products/:id` used to save the raw request body: a blank or non-numeric weight/price (null),
  an unchecked unit, an over-long image address (the `images` column is 191 characters), or a missing product all
  surfaced as a bare 500. It now validates like create (`parseProduct`), changes only the fields sent, ignores unknown
  ones, and answers 400 with a clear message. Descriptions: the column is `TEXT` (65,535 bytes, about 10,000 words) on
  the live database; a larger one is refused with a message. The product page has the site menu, an Add to Cart button,
  and sends logged-out visitors to log in and back to the same product.
- **Cart.** `/cart.html` and an indicator ("Cart (n)") in the site header on every page (it was a pill from `client-session.js`, now removed; pages
  announce changes with a `cart-changed` event). `GET /api/products/cart` returns `items`, `count`, `subtotalUsd`
  (added up in whole cents); `POST /cart/add` merges an item already in the cart; `PATCH /cart/items/:itemId`
  `{quantity 1..99}`; `DELETE /cart/items/:itemId`; another client's line is a 404. No payment yet: the page says so.
- **Treatments to booking.** Every treatment's "Book Appointment" links to `appointment.html?treatmentId=<id>`, and the
  booking page selects that treatment, including after a login detour (`?redirect=` keeps the query). Verified in a
  real browser against the real routes (could not reproduce a wrong selection with the current code).
- **Pictures.** One neutral placeholder, `public/images/placeholder.svg`. `public/js/site-images.js` (loaded in the
  `<head>` of every page) swaps any image that fails to load for it and offers `SiteImages.first(images)`; the shop,
  home carousel, treatments, treatment detail, team and specialist pages use it instead of the old stock-photo
  fallback. Photos for specialists, products, treatments and blog articles are uploaded in the admin (specialists,
  products, treatments already had it; blog is new). Staff can upload (blog photos), and the stored file extension now
  comes from the checked image type, not the uploaded filename. Static marketing images are not editable from the
  admin: home, who-we-are, results and the team hero are fixed in the HTML. The files that 404 on the live site are
  the `before-and-after.html` (was `results.html`) gallery (8), the `team.html` hero (1), and the unused templates `suzanne.html`
  (`/images/team/evelyn-thorne.png`) and `procedure-1.html`; the client supplies replacements.
- **Errors.** `src/lib/errorHandler.js` (used by `src/index.js`): Prisma P2025 (missing item) is a 404, P2003 (still
  linked, for example a treatment with bookings) is a 409, P2000 (too long) is a 400, anything else a 500 logged
  through safeLog. Every admin delete already asked for confirmation; a failed delete now shows its reason instead of
  doing nothing.
- **Auto-assign fix.** The "previous procedure" rule counts only the client's CONFIRMED or COMPLETED bookings of the
  same treatment that START BEFORE the requested time, so an upcoming booking never counts as previous.
- Migration `20261202090000_blog_posts` creates the `BlogPost` table (nothing else). Tests: `test/contentFixes.test.js`,
  plus new cases in `test/autoAssign.test.js` and `test/clientMember.test.js` (the cart now merges duplicates).

## Clients panel, referrals by name and phone, review requests (added 2026-12-03)
- **Clients panel access.** The client's rule: clients can be seen by admin, staff and specialists. `GET /api/clients`
  now answers Super Admin (full rows, as before, and the only one who can delete), Staff and Specialists
  (read-only, limited rows: `id`, `name`, `email`, `phone`, `status` CLIENT or MEMBER, `tier`). A specialist's login
  is also checked in the database (active, password changed) through `checkSpecialistLogin`. Seeing every client's
  contact details does NOT widen anything else: specialist booking data stays scoped to their own bookings, staff
  and other specialists still cannot read questionnaire answers. Sidebar: "Clients" for all three roles, and the
  specialist's own list is now "My Clients". The "Delete refuses clients with history" rule is unchanged.
- **Referrals by name and phone replace referral codes.** `ClientReferral` (one per referred client): the name and
  phone as typed, the normalised phone, the matched referrer, a status, and a reason when unmatched.
  `src/lib/referrals.js` + `src/lib/phone.js`. Asked at registration ("Were you referred by someone?", name and phone,
  both or neither) and, optionally, on the booking page for logged-in clients who have none on file and no confirmed
  appointment yet (`GET /api/account/me` returns `referral: { recorded, canAdd }`, never who). Matching: phone numbers
  are normalised (digits only, leading 00 and US "1" dropped) and match when equal or when their last 10 digits are
  equal; exactly one client must match. No match, several matches, or the client's own number: status UNMATCHED with
  a note, shown first on admin > Referrals with tools to choose the right client or correct the phone and match
  again (Super Admin and Staff). Limit: a local-format number with a leading zero does not match its international
  form; staff match those by hand.
- **The reward is unchanged.** "Referral points" in the client's wording are the existing referral reward: when the
  referred client's FIRST appointment is confirmed, a PENDING (matched) referral becomes EARNED, meaning the referrer
  is owed 10% off, applied by hand and then marked REDEEMED. It is not loyalty points and nothing is applied
  automatically. If staff match an unmatched referral after the first appointment was already confirmed, it is
  earned straight away. EARNED and REDEEMED referrals are locked.
- **Referral codes are gone**: no code field on the booking form, no code issued to bookers, no code in the booking
  response, `/api/referrals/validate/:code` removed, and `referredByCode` in a request is ignored. The old
  `ReferralCode` and `Referral` tables stay in the schema, unused (empty), so nothing was dropped.
- **Review requests.** When a booking is marked complete (by the specialist, Staff or Super Admin), `sendReviewRequest`
  (`src/lib/reviewRequest.js`) emails the client "How was your visit?" with a "Share your feedback" button to
  `/leave-review.html?token=...` (the booking's existing review form), through `sendEmail` with type
  `REVIEW_REQUEST` (so `EMAIL_ENABLED` is respected and every attempt is in the email log). It is fire-and-forget:
  completing never waits for or fails because of the email. The link expires 30 days after the email is sent
  (`Review.expiresAt`; links with no expiry, shared by staff earlier, still work), works once (a second submission is
  a 409, claimed atomically) and there is one review per booking (a booking already reviewed gets no request).
  An expired link is a 410 with a friendly message. Who publishes reviews is unchanged: a submitted review stays
  unpublished until the Super Admin approves it.
- **Review responses were tightened** because they returned the whole booking row: `GET /api/reviews/by-token/:token`
  now returns only `submittedAt`, the treatment name and the appointment time, and `GET /api/reviews/public` only
  rating, comment, date and treatment name. Contact details and notes were never needed there.
- Migration `20261203090000_client_referrals_review_expiry`: one new column (`Review.expiresAt`) and one new table
  (`ClientReferral`). Tests: `test/clientsReferralsReviews.test.js`.

## Inactive-client email campaign (added 2026-12-04)
- **What it is.** ONE campaign email (`EmailCampaign`, a single row with id `main`): subject, body, signature, the weekly
  switch (`enabled`, **default OFF**), `dailyLimit` (default 250), `historyResetAt` and a run lock. Admin > Email
  Campaign (Super Admin only, `public/admin/email-campaign.html`, `src/routes/campaign.js`): write and edit it, Preview,
  "Send test to me", the on/off switch, Send now, Reset sent history, and the recent runs. Body and signature use the
  blog's plain-text marks plus an image line `![alt](/uploads/x.jpg)` (`src/lib/campaignFormat.js`): everything is
  escaped first; links may be http(s) or a /site/path (made a full address); images only from /uploads or https.
  Email styles are written into the tags. The clinic address block (required in marketing mail) comes from the
  shared layout, and the footer line with the unsubscribe link is added to every copy by `campaignEmail()`.
- **Audience** (`src/lib/campaign.js`, `eligibleClients`): registered clients with no booking in the last 90 days or
  more, using their LATEST booking date (PENDING, CONFIRMED and COMPLETED count; DECLINED and CANCELLED do not). A
  client with an upcoming booking is left out; a client with no booking counts from the day they registered; a client
  who unsubscribed is left out. The registration form's old `marketingOptIn` tick is NOT used as a filter (decision for
  the client to confirm: the spec asks for an opt-out model).
- **Once per 90 days.** A real send writes a `CampaignSend` row; a client with one in the last 90 days is skipped. Rows
  are never deleted: "Reset sent history" just sets `historyResetAt`, and sends before it stop counting. Failed or
  skipped attempts write no `CampaignSend`, so they are tried again.
- **Schedule.** `src/lib/campaignJob.js` (started from `src/index.js`, disable with `CAMPAIGN_JOB=off`) calls
  `campaign.tick()` every 30 minutes. It does something only when the switch is on and either an earlier run is
  unfinished, or it is Monday 10:00 Central or later and this week (keyed by that Monday) has no run yet. So a Monday
  the app was down on is made up later in the week. `CampaignRun.weekKey` is UNIQUE and the run row is created
  before any email, so a week can only start once; `EmailCampaign.lockedUntil` (20 minutes, released in a `finally`)
  stops two passes overlapping, even across two app instances. Send now (`POST /api/campaign/send-now`) works whether
  the switch is on or off, takes the same lock, and runs in the background.
- **Daily limit.** At most `dailyLimit` campaign emails a Central day (counted from `CampaignSend`). A run that hits it
  stays RUNNING and the next day's tick carries on with whoever is still due. Brevo's free plan allows 300 emails a day
  in ALL (the appointment emails count too), hence 250 by default. One client's failure never stops the others; five
  failures in a row end that pass (Brevo down or over its own limit) and it is retried later.
- **EMAIL_ENABLED** is respected: when it is not "true", Send now and the job do nothing and record nothing as sent.
- **Logging.** Every campaign send is an `EmailLog` row of type `CAMPAIGN`; test sends are `CAMPAIGN_TEST`. The Email
  Log filter now also knows `PASSWORD_RESET`, `RESCHEDULED`, `REVIEW_REQUEST` (it did not before).
- **Unsubscribe.** Every campaign email has a link to `/unsubscribe.html?t=<token>` and the mail headers
  `List-Unsubscribe` (https) and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (`sendEmail` now accepts
  `headers`). The token is random, made the first time a client is mailed (`Member.unsubscribeToken`). Opening the page
  changes nothing (mail scanners open links); the button, or the mail app's one-click POST, sets
  `Member.emailUnsubscribedAt`. It is honoured from then on, even after a history reset. Transactional email
  (confirmations, reminders, review requests and so on) is not touched. The Clients panel shows it: Super Admin sees
  the date, Staff and Specialists a Subscribed/Unsubscribed column (`marketingUnsubscribed` joins the limited row).
  There is no re-subscribe button yet.
- Migration `20261204090000_email_campaign`: two columns on `Member`, and the tables `EmailCampaign`, `CampaignRun`,
  `CampaignSend`. Tests: `test/emailCampaign.test.js` (mocked Brevo, no real mail).

## Welcome and "request received" emails (added 2026-12-05)
- Two customer emails in `src/lib/customerNotify.js`, built from `welcomeEmail` and `requestReceivedEmail` in
  `src/lib/emailTemplates.js` (same layout, clinic block and button style as the other emails), sent through `sendEmail`.
- `WELCOME` ("Welcome to AuraMed", book button to `/appointment.html`): sent at the end of `POST /api/account/register`,
  only after the account exists.
- `REQUEST_RECEIVED` ("We've received your request"): sent after `POST /api/bookings` saves the request. Shows the treatment
  and the requested time as `centralStamp()` ("dd/mm/yyyy, h:mm AM/PM CT"), says the clinic will confirm shortly and that
  another email follows once confirmed. It never carries notes, questionnaire answers or any health information.
- Both go only to the client's own email, are logged in `EmailLog`, respect `EMAIL_ENABLED` (SKIPPED when off), are not
  awaited and never throw, so registration and booking cannot be slowed or failed by email. Both types are in the Email Log
  filter. No migration (`EmailLog.type` is a plain string). Tests: `test/customerEmails.test.js` (mocked Brevo, no real mail).

## Site consistency (added 2026-11-29)
- **One header and footer.** `public/js/site-chrome.js` builds them and `public/css/site-frame.css` styles them (rules scoped to
  `.site-header` / `.site-footer`, so old per-page copies cannot override them). Every public page and every `/account` page has
  `<div id="siteHeader"></div>` + `<script src="/js/site-chrome.js">` where the header was, `<div id="siteFooter"></div>` where
  the footer was, and links `site-frame.css`. To change the menu or footer, edit `site-chrome.js` only. The footer is the home
  page's (including its "Stay Informed" box, which like the home page's does nothing yet). `site-chrome.css` is now only the base look
  for pages with no styles of their own (blog, cart, product); `account/account.css` is the base for `/account` pages.
  Menu links are absolute (`/shop.html`), and the current item is worked out from the address (or `data-active` on `#siteHeader`).
- **Signed-in state is in the header**, not a pill and not an account nav bar (both removed; `client-session.js` and
  `MemberAuth.renderNav` are gone). Signed in: "Signed in as <first name>", My Account, Cart (n), Log out. Signed out: Log in,
  Create account (they carry `?redirect=` back to the page). The header checks `/api/account/me` once (drops a stale token,
  learns the first name) and `/api/products/cart`. Pages tell it things changed with `cart-changed` (`detail.count`) and
  `client-name-changed` events (`MemberAuth.showName` fires the latter).
- **Phone menu.** At 1060px and below the menu folds behind a hamburger button (`#navToggle`, `aria-expanded`, `aria-controls`).
  The panel holds all links, the Matrix links, the sign-in links and Book Appointment. Escape and a click outside close it,
  focus returns to the button, and it closes on a link click or when the window grows. The Matrix drop-down on wide screens
  also opens on keyboard focus. Keep `BREAKPOINT` in `site-chrome.js` equal to the media query in `site-frame.css`.
- **My Account** (`account/dashboard.html`): welcome, quick actions (Book, Shop, Cart, Profile), Upcoming appointments (Reschedule,
  Questionnaire actions, as before), Membership (privileges shown for active members, from `/api/account/membership/plans`),
  Loyalty points. Data and rules are unchanged. Reschedule-once wording is still the server's.
- **Profile and password.** `PATCH /api/account/profile` (name, email, phone) now also turns a unique-constraint race on email into
  a 409. New `POST /api/account/password` `{currentPassword, newPassword}` (page: `account/password.html`, linked from the profile
  page): current password required, new password at least 8 characters (the registration minimum, `MIN_PASSWORD_LENGTH` in
  `src/routes/account.js`; staff passwords are 10, a separate rule). A wrong current password is a **400**, not a 401, because
  `MemberAuth.authFetch` treats 401 as "session ended". Other sessions are not revoked (tokens are stateless).
  Tests: `test/clientProfilePassword.test.js`.
- No migration.
- `design/dashboard-reference.html` is a static dashboard mock-up kept for reference. No page uses it.
- Checked 2026-11-29 in headless Chrome at 1366px and 390px: no sideways scrolling on any page tested, hamburger opens and closes,
  signed-in and signed-out headers both render. The home page scrolls sideways by 21px on desktop because of `.ceo-info`
  (older home-page markup). Fixed 2026-11-29: the `.ceo-container` columns were `45% 55%` plus a gap, now `minmax(0, 45fr) minmax(0, 55fr)`.
- `.link-row a` (dark link colour) used to override the white text of a primary button inside a `.link-row` ("Become a member"
  was dark on dark). `.link-row a.btn:not(.ghost)` now keeps it white.
- `POST /api/account/register` answers 400 "Please complete these details: ..." naming any missing required detail (gender,
  nationality, address, emergency contact name, relationship, phone). These columns are required in the database, so before
  this a request without them was a 500. The register form already requires all six. Test: `test/clientProfilePassword.test.js`.

## Enquiry replies, threads and dashboard charts (added 2026-11-29, branch `enquiries-and-charts`)
- **Respond** (`POST /api/enquiries/:id/reply {message}`, Super Admin and Staff, max 5000 characters). The reply is saved first
  (`EnquiryReply`: text, `sentByName` copy, `emailStatus` PENDING then SENT, FAILED or SKIPPED, `emailError`), then emailed to the
  address the enquirer gave through `sendEmail` (type `ENQUIRY_REPLY`, in the Email Log filter), using `enquiryReplyEmail` in
  `emailTemplates.js` (same layout and clinic block, the original message quoted, everything escaped). Reply-To is `MAIL_REPLY_TO`
  (already set on the VPS; if it is empty there is no Reply-To). The response always says how the email went and the page shows it:
  a failed or skipped send is shown in red or amber and kept on the reply, never hidden. The enquiry becomes Responded only when the
  email was SENT, so an unsent reply leaves the thread flagged. There is no resend button: staff write the reply again.
- **Discard** (`DELETE /api/enquiries/:id`) is Super Admin only (Staff get 403); the page shows Staff a disabled button, and asks
  for confirmation. It deletes the enquiry and its replies. The existing "Mark Responded" button and `PATCH /:id/status` are unchanged.
- **Threads.** `GET /api/enquiries/threads` (Super Admin and Staff) groups enquiries by sender email (lower-cased and trimmed) with
  our replies in time order (`src/lib/enquiryThreads.js`, pure). A thread is flagged "Waiting for a reply" when any of its
  enquiries is still NEW; flagged threads sort first, then most recent activity. Nothing extra is stored at intake: a new
  website-form message joins the thread because the grouping is done at read time, so older enquiries are grouped too.
  `GET /api/enquiries` (flat list) is unchanged. The page now escapes every value (it used to insert the public form's text as raw HTML).
- **Not built: reading replies sent straight to info@.** That would need inbound email handling: either a provider inbound-parse
  address (for Brevo, a subdomain whose MX points at Brevo plus a webhook route that checks a secret) or polling the info@ mailbox
  over IMAP (needs its credentials and where it is hosted), then matching the sender to a thread, stripping quoted text, ignoring
  duplicates and auto-replies, and a Reply-To that points at the inbound address.
- **Dashboard charts** (`GET /api/dashboard/charts`, Super Admin and Staff, identical response, counts and specialist names only,
  no money). Window: the last 12 clinic weeks (Monday to Sunday, Central Time) by appointment time, `weekStarts()` in
  `clinicTime.js`. `src/lib/dashboardCharts.js` builds: bar = bookings per specialist (declined and cancelled left out, more than
  8 rows fold into "Others"); line = bookings per week; pie = status split of all requests; histogram 1 = appointments by start
  hour (Central, 9 AM to 6 PM at least); histogram 2 = days between the request being sent and the appointment (2-day bins,
  "14+" last). Drawn as plain SVG by `public/admin/dashboard-charts.js` (no library, no outside requests, a text description on
  each chart, empty states). Everything already on the dashboard is unchanged. The chart load has its own error handling.
- Migration `20261206090000_enquiry_replies` (additive: table `EnquiryReply`, index on `Enquiry.email`).
  Tests: `test/enquiries.test.js`, `test/dashboardCharts.test.js` (`fakePrisma` gained `enquiry` and `enquiryReply`).

## Payments: deposits, refunds, coupons, membership auto-activation (added 2026-11-29, branch `payments-core`)
Source: the client's answers. **PayPal Checkout (Orders v2) only** (PayPal account, debit or credit card, paid on PayPal's own page, so card
data never reaches this server). USD. No Stripe. No tax lines anywhere (the client does tax in their own books).
- **The order's experience context goes under `payment_source.paypal.experience_context`, never in `application_context`
  (learned the hard way, 2026-12-01).** Commit `e16692f` put `landing_page: "GUEST_CHECKOUT"` into the order-level
  `application_context` to show PayPal's card form before its login box. Live PayPal rejects that field there outright:
  `400 INVALID_REQUEST`, `/application_context/landing_page`, `INVALID_PARAMETER_VALUE`. **Every** order failed from the moment it
  deployed: deposits worked 4/4 before the 2026-11-29 21:17 restart and failed 3/3 after it, each surfacing to the client as "We could
  not start the payment. Please try again in a moment." Order-level `application_context` is deprecated in Orders v2 anyway. Verified
  against `api-m.paypal.com` with create-only orders on 2026-12-01: the same `landing_page` under
  `payment_source.paypal.experience_context` is **accepted**, with or without it. Note that shape answers **HTTP 200 with a
  `payer-action` link**, not 201 with `approve`, so `createOrder` accepts either rel. Before changing this body again, prove it with a
  live create-only order (create only, never approve or capture): the unapproved order just expires.
- **Second lesson from the same outage: `createOrder` must surface PayPal's reason.** It used to throw a fixed string, so PayPal's
  status, error name and detail were discarded and a total outage looked like one anonymous log line. It now throws through
  `problem(r, ...)`, like `captureOrder` and `refundCapture` already did, carrying PayPal's HTTP status, error name, `debug_id` and
  detail. The response body holds no credentials and no access token, so nothing secret is logged, and the client-facing 502 message is
  unchanged. The PayPal mock in `test/helpers/payHarness.js` used to return 201 + `approve` unconditionally, which is why no test could
  catch `e16692f`; it now mirrors the live 200 + `payer-action`, and `test/payments.test.js` covers a non-2xx rejection and a 2xx
  response with no usable link.
- **The switch.** `PAYMENTS_ENABLED` is OFF unless it is exactly `true` (`paymentsEnabled()` in `src/lib/paymentRules.js`). Off means the site
  behaves as before payments existed: no deposit, `POST /api/bookings` works as it did, no online cancelling, coupons are not applied,
  memberships are bought as pending requests and activated by hand with "Mark paid and activate". It also needs `PAYPAL_CLIENT_ID`,
  `PAYPAL_CLIENT_SECRET`, `PAYPAL_ENV` (`sandbox` or `live`; the old `PAYPAL_MODE` is still read) and, for webhooks, `PAYPAL_WEBHOOK_ID`
  (documented in `.env.example`; real values only in the server `.env`). `GET /api/payments/config` (public) says whether deposits are on.
  **Behaviour change to know about:** the membership PayPal adapter used to switch on whenever the credentials were set; it now also
  needs `PAYMENTS_ENABLED=true`. (`test/clientMember.test.js` was updated for that.)
- **Money is integer cents** (`src/lib/paymentRules.js`; percentages round half up; `Payment.amountCents` is authoritative and `amountUsd`
  is kept in step for the old page). Every amount is worked out on the server from the treatment price and the coupon; amounts sent by the
  browser are ignored (tested). Deposit = 25% of the price after any coupon. The balance is shown on the booking page and paid at the clinic
  (it is not collected or recorded by the system).
- **Deposit flow** (`src/lib/deposits.js`, routes in `src/routes/payments.js`). `POST /api/payments/quote` shows the amounts.
  `POST /api/payments/deposit/start` validates the whole request exactly as before (`src/lib/bookingRequest.js`: `prepareBookingRequest`),
  stores the request body as a draft on a PENDING `Payment`, creates the PayPal order and returns its approval address. **No booking exists
  until the deposit is captured**; with payments on, `POST /api/bookings` answers 402 `DEPOSIT_REQUIRED`. PayPal then returns the browser
  to `GET /api/payments/deposit/return` and/or sends a webhook; `captureDeposit()` captures, checks currency, amount and `custom_id`, and
  only then calls `createBookingRequest` (auto-assign, staff and specialist emails, request-received email, referral: all as before).
  The draft holds health answers, so it is dropped as soon as the request is created, cancelled, failed, or not paid within 60 minutes.
  A zero deposit (free treatment, or a 100% coupon) creates the request at once with no PayPal step.
- **Idempotency.** The first caller to flip the Payment PENDING to PAID wins and is the only one that creates the request; the booking is
  linked to its payment inside the same transaction (`Payment.bookingId` is unique), and a short lock stops a retry running at the same time.
  PayPal calls carry `PayPal-Request-Id` (`order-<id>`, `capture-<id>`, and the refund key). Webhook events are recorded in `PaymentEvent`
  and a repeated event id is skipped. Refunds carry a unique `requestKey` (`decline:<booking>`, `cancel:<request>`, `autofail:<payment>`)
  stored in `PaymentRefund`, so repeating an action never pays out twice. Tested with the return and the webhooks arriving together.
- **Webhook** `POST /api/payments/paypal/webhook`: every event is verified with PayPal's verify-webhook-signature API (needs
  `PAYPAL_WEBHOOK_ID`; without it nothing is trusted). Events handled (`src/lib/paypalWebhook.js`): `CHECKOUT.ORDER.APPROVED` (captures, so a
  client who closes the tab after paying is still booked), `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DENIED`,
  `PAYMENT.CAPTURE.REFUNDED` (records a refund made in the PayPal dashboard; refunds this system made carry their own key as `custom_id`
  and are ignored here). Everything else is acknowledged and ignored.
- **Payment statuses:** PENDING, PAID, FAILED, EXPIRED (not paid in time or closed on PayPal), REVIEW (PayPal captured an unexpected amount:
  nothing is created and the Super Admin gets a notice), PARTIALLY_REFUNDED, REFUNDED. If a deposit is paid but the request cannot be created
  (for example the treatment was removed meanwhile) it is refunded in full automatically (`failAndRefund`) and the Super Admin is told; a
  temporary database failure keeps the payment and the draft and is retried by the next return or webhook.
- **Decline = full refund.** `PATCH /api/bookings/:id/decline` refunds the whole deposit (`refundDepositOnDecline`), whoever declines. The
  response carries `refund`: the amount only for the Super Admin, never for Staff. A failed refund is shown (admin page alert, `PAYMENT_ATTENTION`
  notice), the booking stays declined, and declining again retries it. The decline email gains a refund sentence when a refund was made.
- **Cancellation** (`src/lib/cancellations.js`, `src/routes/cancellations.js`, Super Admin only). A client can ASK to cancel a PENDING or
  CONFIRMED booking only while it starts at least 48 hours from now (`cancellationEligibility`: 48 elapsed hours, so it is the same instant in
  every time zone; exactly 48 hours is allowed). Inside 48 hours there is no option (the account page says so and points to reschedule once).
  A request (`POST /api/account/bookings/:id/cancel-request`, one open request per booking via `openKey`) cancels nothing: it creates a
  Super-Admin-only notice and an email to the Super Admin. The admin page shows each pending request with the exact refund. **Confirm** refunds
  the deposit less 10% of the deposit (the 10% rounds half up; `cancellationRefund`) through PayPal, then in one transaction sets the request
  CONFIRMED (who and when) and the booking CANCELLED, and emails the client. **If PayPal refuses, the admin sees PayPal's reason, the booking stays
  uncancelled and the request stays pending** (`lastError`); trying again is safe. **Reject** keeps the booking and tells the client.
  A cancelled booking is gone from the schedule, the specialist portal and, for Staff and specialists, the Sessions panel
  (`hideCancelled`); the Super Admin still sees it. A booking with no deposit is cancelled with nothing to refund.
- **Coupons** (`src/lib/coupons.js`, `src/routes/coupons.js`, Super Admin only): code (3 to 40 of A-Z, 0-9, `_`, `-`, stored upper case),
  whole percent 1 to 100, active flag. Code and percent can be edited only until the coupon is used. **Reading of "cannot be used more
  than once": a code is redeemable once in total, by anyone; after that it is spent.** (If the client meant once per client, add a
  `CouponRedemption` table keyed by client and coupon and check it in `peek`/`reserve`; the rest stays.) Redemption records who and where
  (`redeemedById`, `redeemedForType` BOOKING, `redeemedForId`). While a client is on PayPal the coupon is held for 60 minutes (atomic
  `reserve`), freed if the payment fails or is closed, spent when the request is created. A declined or cancelled booking does not give the
  coupon back. Unknown, inactive, used and held codes all give the same answer. It applies to treatment prices at booking only (shop orders
  later reuse `peek`/`reserve`/`redeem`); it does not apply to gift cards (none exist).
- **Membership auto-activation** (`src/lib/membershipPay.js`). A membership paid through PayPal (return or webhook) is captured, its amount
  checked against the membership's own price, recorded in `Payment` (kind MEMBERSHIP) and activated by the same `svc.activate` as "Mark paid
  and activate" (same-tier renewal starts at the current expiry; a different tier is refused while one is running, in which case the payment is
  kept on record, nothing is activated and the Super Admin is told). The winner of the activation creates an in-app notice and emails Super
  Admin and Staff (no amounts in either). Manual Mark paid is unchanged and creates no notice.
- **Notices** (`Notice`, `NoticeRead`, `src/lib/notices.js`, `GET /api/notices`, `POST /api/notices/:id/read`, Super Admin and Staff): a card
  on the admin dashboard, newest first, read state per admin. Audience `ADMINS` (membership purchases) or `SUPER_ADMIN` (cancellation requests,
  payment problems). Notices never contain money amounts because Staff read them.
- **Payments page** (`GET /api/payments`, Super Admin only) is now built field by field (it used to return raw booking rows). It shows
  deposits, memberships and manual rows with refunds, status and notes; the stored draft is never returned. Dashboard revenue counts paid
  payments net of refunds (a cancellation keeps its 10%); unfinished online checkouts are not "pending payments".
- **Not built (by design):** inbound reconciliation jobs, partial-refund tools, a screen to record the clinic balance, tax, gift cards, shop
  checkout. A paid deposit has no admin "refund" button other than decline and cancellation (any other refund is made in PayPal and picked up by
  the `PAYMENT.CAPTURE.REFUNDED` webhook).
- Migration `20261207090000_payments_core` is additive (new columns on `Payment`, new tables `PaymentRefund`, `PaymentEvent`,
  `CancellationRequest`, `Coupon`, `Notice`, `NoticeRead`). Tests (PayPal and Brevo mocked, `test/helpers/payHarness.js`): `payments`,
  `cancellations`, `coupons`, `membershipPaid` test files. The in-memory database now enforces unique columns like the real one.

## Gift cards, shipping regions and shop checkout (added 2026-11-29, branch `gift-cards-shop`)
Builds on the payments work above: PayPal Checkout only, USD, no tax lines, everything behind `PAYMENTS_ENABLED` (off means the site behaves as
before: gift cards cannot be bought online, the cart has no checkout and keeps its old "coming soon" note).
- **Shared payment code.** The generic parts of "pay on PayPal, then create the thing once" now live in `src/lib/onlinePayments.js`
  (`startPayment`, `captureAndFinish`, `refundPayment`, `failAndRefund`, `cancelPayment`, `failPayment`). Each kind registers a `finish(payment)`
  (`DEPOSIT` in `deposits.js`, `GIFT_CARD` in `giftCards.js`, `ORDER` in `shopCheckout.js`). So all three have the same tested guarantees: the
  amount comes from the server, the capture is checked (currency, amount, `custom_id`), the first caller to flip the Payment to PAID is the only
  one that creates anything, the draft the client typed is dropped once used or abandoned, and if the thing cannot be created after payment the
  payment is refunded in full and the Super Admin gets a notice. The webhook dispatches by the payment's kind (`paypalWebhook.js`).
- **Gift cards** (`src/lib/giftCards.js`, `src/routes/giftCards.js`, public page `public/gift-cards.html`, admin `admin/gift-cards.html`).
  Exactly eight fixed cards (`CATALOG_USD`: 50, 100, 250, 700, 1000, 3000, 5000, 10000). `GET /api/gift-cards/catalog` is public; the page links
  from Matrix (header, phone menu and footer, all from `site-chrome.js`). A logged-in client buys ONE card per purchase (`POST /api/gift-cards/purchase`,
  amount must be one of the eight and the server sets the price; recipient name, email and phone are required; a coupon is refused with 400:
  coupons do not apply to gift cards). The card and its code exist only after the payment is captured. **Code**: 16 symbols from a 32-symbol
  alphabet without 0, O, 1, I, drawn with `crypto.randomInt` (80 bits), shown as `XXXX-XXXX-XXXX-XXXX`, unique (database unique index, a clash is retried).
  The recipient is emailed the code and amount (`GIFT_CARD`, house layout and clinic block); the buyer gets a short receipt (`GIFT_CARD_RECEIPT`)
  that does NOT repeat the code. `GiftCard.emailStatus` records how the recipient email went, so a failure shows on the admin page.
  Admin (Super Admin and Staff): list with code, amount, recipient, purchase date, status (ACTIVE or USED) and remaining balance, search by code
  (ignores case, dashes and spaces), history, and **record use at the spa**: `POST /api/gift-cards/:id/redeem {amountUsd}` takes the amount (dollars,
  up to two decimals, greater than zero) off the balance atomically and writes a `GiftCardRedemption`; more than the balance is refused (409), so the
  balance never goes below zero and two people cannot spend the same money. Resending the recipient email is Super Admin only
  (`POST /api/gift-cards/:id/resend`, the outcome is shown). A gift card is redeemed at the spa; it is not accepted as online payment.
- **Shipping regions** (`ShippingRegion`, `src/routes/shippingRegions.js`, admin `admin/shipping-regions.html`): name (unique) and rate in USD
  (0 allowed). Super Admin adds, edits and deactivates (never deletes); Staff can only view (`canEdit` is false for them and POST/PATCH answer 403);
  clients and specialists have no access. Clients get `GET /api/shop/regions`, which lists ONLY active regions; checkout refuses an inactive,
  unknown or missing region whatever the browser sends.
- **Shop checkout** (`src/lib/shopCheckout.js`, `src/routes/shop.js`, the cart page `public/cart.html`). Login required. The client chooses Delivery
  or Pickup. Delivery needs an active region from the dropdown and street, town and phone; the region's rate is added. Pickup has no shipping and
  needs nothing else. A coupon takes its percentage off the ITEMS only (not shipping) and is single use as before (held while paying, spent when the
  order is paid). Totals are worked out on the server in cents from the products' current prices (`POST /api/shop/checkout/quote` shows them;
  amounts in the request are ignored). `POST /api/shop/checkout/start` makes a PENDING `Payment` (kind ORDER) holding the order as a draft and
  returns the PayPal address; the order exists only once the capture is confirmed. A total of zero (for example a 100% coupon on pickup) places the
  order at once without PayPal.
- **A paid order** is a new `Order` row (status `NEW`) with `placedAt`, fulfilment, region name and rate, address, subtotal, discount, shipping,
  total and coupon copied onto it, and each `OrderItem` keeps `unitCents` and `productName` (prices at purchase time; later price, name or region
  changes never alter it). The paid items leave the cart (anything added while paying stays). `Order.status = "pending"` is still the open cart.
  The client is emailed a confirmation (`ORDER_CONFIRMATION`, items, shipping, total, no tax lines) and Super Admin and Staff a notification
  (`NEW_ORDER_STAFF`, same recipients as a new booking request, no amounts) through `staffNotify.notifyNewOrder`.
- **Stock.** There was no stock before, so `Product.stock` (nullable integer) was added: blank means not counted, 0 shows "Out of stock" on the shop
  grid and product page and cannot be added to a cart. Stock is taken atomically when the order is placed (only if enough is left); if something sold
  out while the client was paying, the whole payment is refunded and nothing is created. The cart (`GET /api/products/cart`) now flags each item
  with `issue` (`REMOVED`, `OUT_OF_STOCK`, `LOW_STOCK`), a clear `message` and `available`, the cart page shows them and disables paying, and
  checkout answers 409 `CART_PROBLEMS` with the same list. The admin Products form has an optional Stock field.
- **Admin Orders** (`src/routes/orders.js`, `admin/orders.html`, Super Admin and Staff; an open cart is not an order). Status: Delivery orders are
  New, Shipped or Completed; pickup orders New, Ready for pickup or Completed (`PATCH /api/orders/:id/status`). The Super Admin sees prices and totals;
  **Staff see items, quantities, client contact, address and status but no payment figures** (decision: same rule as the dashboard; to show Staff the
  amounts, change `orderView` in `shopCheckout.js`). Changing a status sends no email.
- Payments page: gift cards and orders appear as "Gift card" and "Shop order". New email types in the Email Log filter: `GIFT_CARD`,
  `GIFT_CARD_RECEIPT`, `ORDER_CONFIRMATION`, `NEW_ORDER_STAFF`.
- **Not built:** a "my orders" page for clients, refunds of shop orders, paying with a gift card online, editing a gift card's recipient, tax.
- Migration `20261208090000_gift_cards_shop` is additive (nullable columns on `Product`, `Order`, `OrderItem`; new tables `ShippingRegion`,
  `GiftCard`, `GiftCardRedemption`). Tests (PayPal and Brevo mocked): `test/giftCards.test.js`, `test/shopCheckout.test.js`.

## Home cards, Pay now, Before and After, product size, membership rename (added 2026-12-01, branch `site-and-membership-updates`)
- **Home page modality cards.** The four Clinical Modalities photos (Face, Skin, Body, Wellness) were different
  heights: `.treatment-card img` had `height: 60%` of the card and the default `flex-shrink: 1`, so a longer
  description squeezed one card's photo shorter than its neighbours'. The photo is now `flex: 0 0 auto` with a
  fixed `height: 300px` (240px below 768px, where the card height goes `auto` so the text still fits), and
  `.treatment-info` is `flex: 1 1 auto; min-height: 0`. Checked in headless Chrome: all four render 282x300 at
  1366px and 247x240 at 390px, `object-fit: cover`, flush with the top of the card, from source images whose
  natural sizes are 600x400, 600x378 and 600x698. No sideways scrolling at 390px.
- **"Pay now" everywhere.** The shop checkout (`cart.html`), gift cards (`gift-cards.html`) and the booking
  deposit (`payment-panel.js`, button was "Pay Deposit and Request Appointment") now read **Pay now**, and the
  "taking you away" labels read "Taking you to checkout...". The copy beside each is one sentence:
  "Secure payment. Pay with PayPal, debit card or credit card." **Label and copy only: no payment logic,
  `src/lib/paypal.js` and the checkout routes are untouched.** One real bug fixed while here: on a failed submit
  `render-appointment.js` reset the button to "Request Appointment" even with deposits on, so `paying` moved out
  of the `try` block and the reset keeps the paying label.
- **"Our Results" is now "Before and After"**: menu, footer, `<h1>` and `<title>`. `public/results.html` is
  `public/before-and-after.html`, and `/results.html` and `/results` answer **301** to it from `RENAMED_PAGES`
  in `src/index.js`, registered before `express.static` so a renamed page always redirects. Put any future page
  rename in that map. The home page's own "Our Results Speak For Themselves" section is marketing copy, not the
  menu item, and was left alone (it links nowhere; worth pointing at the new page if the client wants that).
- **Product measurement.** `Product.unit` (`mg | g | kg | t | lb | ml | l`) and `Product.sizeValue`, both
  optional, shown as "50 ml" on the shop card, the product page and the admin table. The admin form has a number
  input and a dropdown with the full names (Milligram, Gram, Kilogram, Tonne, Pound, Millilitre, Litre). One of
  the pair without the other is a 400: a product never shows a bare number or a bare unit. `weightValue` and
  `weightUnit` are **retired, not dropped**: both are now nullable, the API still accepts them, and
  `public/js/product-format.js` falls back to them (KG/GRAMS/LITER map to kg/g/l) so a product saved before this
  still reads. `VALID_UNITS` in `src/routes/products.js` and `ProductFormat.UNITS` must stay in step.
- **Shop cards show 25 words.** `ProductFormat.shortDescription` cuts a listing description to 25 words and adds
  an ellipsis (whitespace collapsed first, so a line break is not a word). The full text is only on the product's
  View page, which is unchanged. `product-format.js` is a plain browser script that also `module.exports`, so the
  tests run the same code the pages do.
- **Memberships renamed and repriced.** PREMIUM and VIP are retired. On sale: **BOTANICAL BALANCE $59**,
  **GLOW RITUAL $159**, **RADIANCE LUXURY $259** a month, with the privileges the client gave, seeded into
  `MembershipTier` and editable at admin > Membership Fees.
  - **The stored `tier` IS the name shown to clients** ("BOTANICAL BALANCE", with the space). That is why every
    page that already printed `tier` needed no lookup table. `MONTHLY_USD` in `src/lib/membership.js` holds the
    monthly charge; `seedPrice(tier, months)` is the charge times the months, worked out in whole cents.
  - **Durations stay 1/3/6/12 months** and the seeded longer prices are straight multiples with no bulk discount
    (so 12 months of BOTANICAL BALANCE is $708). **This is an assumption**: the client said "monthly charges" and
    gave one price per package. If they want monthly only, cut `DURATIONS` to `[1]`; if they want a discount for
    longer terms, Super Admin edits the price grid. Nothing else changes either way.
  - **Existing members keep working and nothing was migrated.** `RETIRED_TIERS` and `RETIRED_SUCCESSOR` in
    `membership.js`: a PREMIUM or VIP `Membership` row is untouched, stays ACTIVE to its own end date at the
    price paid, and shows under its own name in the Members panel. It cannot be bought or renewed
    (`isValidPackage` only allows the three on sale), and the 409 for a tier change while active now says the
    package is no longer sold and names the successor. `membershipView` carries `tierRetired` and
    `tierSuccessor`, which the membership page and the account dashboard use to word it honestly.
    **Mapping, for the record: PREMIUM → BOTANICAL BALANCE, VIP → GLOW RITUAL** (entry and step up; RADIANCE
    LUXURY is new). That mapping is only what we *offer* them next. **No existing row is rewritten, so nobody is
    moved onto a tier they did not pay for.** Rewriting them needs the client's say-so.
  - `GET /api/account/membership/plans` gains `onSale` and `monthlyUsd` per plan, and appends the client's own
    retired package with no prices so they can still read their privileges. `GET /api/memberships/fees` gains
    `monthlyUsd` and `retiredTiers` (listed only while a member is still on one); a retired package's privileges
    can be corrected, its prices cannot be set.
- **Migrations** `20261209090000_product_measurement` and `20261209090100_membership_tiers_rename`. Additive
  apart from making the two weight columns nullable and deleting the retired `MembershipFee` rows (price
  configuration, not history). **Back up the live database first**, on the VPS:
  `mysqldump -u <user> -p --single-transaction --routines <database> > ~/backups/auramed-$(date +%F-%H%M).sql`
  then `npx prisma migrate deploy` (or `migrate dev`, per the deploy flow) and `pm2 restart auramed`.
- Tests: `npm test`, 311 passing. New cases in `test/contentFixes.test.js` (measurement, the 25-word cut, the
  legacy fallback), `test/membership.test.js` (the three packages, the seeded prices, retired packages) and
  `test/clientMember.test.js` (an existing PREMIUM member stays active, cannot renew, and can buy once it ends;
  the fees endpoint). The membership tests were renamed from PREMIUM/VIP to the two packages that replace them;
  their seeded prices were left as they were, since each test seeds its own `MembershipFee` rows.

## Appointment reminders and the thank-you note (added 2026-12-01, branch `reminders-and-thank-you`)
- **Automatic reminders.** `src/lib/reminders.js` plus the job in `src/lib/reminderJob.js`, started from
  `src/index.js` beside the campaign job. Every **12 minutes** it looks at CONFIRMED bookings starting within
  the next 14 days and sends whatever is due: **two weeks, one week, one day and three hours** before the
  start. Times in the email are Central (`emailTemplates` formats every date in `America/Chicago`).
  `REMINDER_JOB=off` stops a copy of the app (a local one) from sending.
- **All the rules live in one pure function**, `dueOffsets(booking, now, alreadySent)`, so they are tested
  without a database (`test/reminders.test.js`):
  - CONFIRMED only. Cancelled, declined, pending and completed get nothing.
  - Nothing once the appointment has started (a minute before is still fine).
  - **A reminder whose moment passed before the booking was confirmed is skipped for good.**
    `eligibleFrom` is the later of `createdAt` and `confirmedAt`, so a booking made two days ahead gets the
    one-day and three-hour reminders only, and confirming a 30-day-old request ten days before the start does
    not release the two-week one. Without that gate every overdue offset would fire at once on the next tick.
- **No duplicates, ever.** New table `BookingReminder` with a **unique index on (bookingId, offset)**. The row
  is written BEFORE the email is sent, so it is the claim: two ticks running together cannot both send, the
  second insert hits P2002 and that offset is left alone. The row then records the outcome
  (SENT/FAILED/SKIPPED). **A failed reminder is not retried** so the same one can never arrive twice; the
  reason is in the Email Log. If a reminder matters more than that, add a bounded retry, but accept the risk.
- Reminders are logged as the existing type **`REMINDER`**, so staff see automatic and hand-sent reminders
  together in the Email Log. **Side effect to know about:** the 12-hour cooldown on the manual
  "Send reminder" button (`REMINDER_COOLDOWN_MS` in `bookings.js`) now also counts automatic ones, so staff
  may see "A reminder was already sent recently" with no sender name. They can still force it.
- A **reschedule** moves `requestedDatetime`, so later reminders follow the new time, but offsets already sent
  are not re-sent for the new date. The RESCHEDULED email covers the change.
- **Thank-you note.** `src/lib/thankYou.js`, type `THANK_YOU`, template `thankYouEmail`. Sent when a booking
  is marked complete, from both callers (`bookings.js` and `specialistPortal.js`), fire-and-forget beside the
  existing review request, so completing a session never waits for or fails on email. **Once per booking:**
  `shouldSendThankYou` (pure, tested) refuses when a `THANK_YOU` EmailLog row with status SENT already exists.
  A FAILED or SKIPPED attempt does not block a later one, so a note that was skipped while email was off can
  still go out. Completing is itself idempotent, so this is a second belt as much as the first.
- `reminderEmail` gained two optional fields, `lead` and `subject`, used only by the automatic reminders
  ("Your appointment is tomorrow"). Called without them it is byte-for-byte the reminder staff send by hand.
- **The WELCOME email was already working and was not rebuilt.** `notifyWelcome` on
  `POST /api/account/register` (`src/routes/account.js`), type WELCOME, covered by `test/customerEmails.test.js`
  (sent to the new client only, logged, survives a Brevo failure and EMAIL_ENABLED off). Subject
  "Welcome to AuraMed"; body: "Hello <first name>," then "Thank you for creating your account with us. We are
  delighted to have you, and we look forward to caring for you." and "When you are ready, you can choose a
  treatment and request a time that suits you."; a "Book an appointment" button to `/appointment.html`; the
  house clinic block (Suzanne Gunn FNP, 9561 W. 87th St, Overland Park KS 66212, (816) 705-6199, opening hours).
- Migration `20261210090000_booking_reminders`: one new table, nothing else. Tests: `test/reminders.test.js`
  (9 cases, logic only). 320 passing.

## Real logos, the FAQ page and the Terms page (added 2026-12-01, branch `logos-faq-terms`)
- **Source material is git-ignored.** The client folder `client-assets/` holds the logos, the two source
  PDFs **and a customer database PDF**, so the whole folder is in `.gitignore`. Never commit it. The logos are
  copied into `public/images/` and the two pages are generated from the PDFs, so the repo carries the output
  and not the client data.
- **Logos.** `public/images/logo.png` (dark, 800x200) in every header, `footer-logo-inverted.png` (white,
  800x200) in every footer, the admin sidebar and the email header, `auramed-favicon.png` (200x200) as the
  favicon. Changed in the **shared files only**, not in 60 pages: `public/js/site-chrome.js` (header and
  footer for every public and account page) and `public/admin/admin.js` (admin sidebar). Both also **inject
  the `<link rel="icon">` into `<head>` at runtime**, which is why no page needed its own tag. The three
  exceptions, which do not load either file, carry the tag directly: `admin/forgot-password.html`,
  `admin/reset-password.html`, and `admin/login.html` (which also shows the dark logo in its login box).
  Sizes live in `site-frame.css` (`.site-header .logo img`, `.site-footer .footer-brand img`) and
  `admin-shell.css` (`.sidebar-brand img`). **Checked in a real browser on five pages:** the dark logo sits
  on a light header (luminance 0.97) and the white one on the dark green footer (0.15), both fully loaded.
- **Email header.** `brandMark()` in `emailTemplates.js` uses the inverted logo at an absolute
  `${SITE_URL}/images/footer-logo-inverted.png`, because mail clients cannot follow a relative path. With no
  SITE_URL (a local run) it falls back to the wordmark the layout always used, so nothing breaks offline.
- **FAQ and Terms are generated, not hand-written.** `scripts/parse-content-pdfs.js` parses
  `pdftotext -layout` output and `scripts/build-content-pages.js` writes `public/faq.html` and
  `public/terms.html`. Re-run after any PDF change:
  `pdftotext -layout "<pdf>" faq.txt` then `node scripts/build-content-pages.js faq.txt terms.txt`.
  The builder **refuses to write** unless it parses exactly 223 questions in 21 categories, so a parsing
  regression cannot quietly publish a half-empty page.
  - The FAQ's structure: categories are `NN / Name` at the left margin, and **every question is one line
    ending in a question mark** (the document has exactly 223, matching its own stated count). That is the
    rule the parser uses; an earlier attempt to split on blank lines gave 149, because several categories run
    their questions together with no blank line between them.
  - Design: the site's own palette and fonts, the shared header and footer, native `<details>` so questions
    expand with no JavaScript, a contents grid, and a search box. **`site-chrome.css` sets a dark colour on
    every h1 and h2**, so the dark hero has to say `color: #fff` explicitly or the heading is invisible.
    Search matches the category name as well as the question, so "botox" finds all 17, not just the 3 that
    repeat the word.
  - **Wording is verified, not assumed:** a check re-parses the PDFs, pulls the text back out of the
    generated HTML and compares every question, answer, heading and paragraph. It matched exactly.
- **The FAQ PDF's last page is an internal review page** that says "Remove this page before public posting".
  `INTERNAL_NOTES` in the builder keeps that note, "Internal publication review" and the "Benchmark
  resources" note off the site. The clinical disclaimer on the same page is real patient-facing copy and is
  kept. **That page also lists content the client still has to approve: see the report.**
- **Links.** Footer: "FAQ" and "Terms of Care" now point at the two pages (both were dead `#` links, as was
  the header Matrix drop-down). Contact page points at the FAQ above the form. "By booking you accept our
  Terms" on `appointment.html`, "By ordering you accept our Terms" in the cart checkout panel, and "By buying
  you accept our Terms" on the gift card form.
- **No sitemap exists** in this repo, so there was nothing to add the two pages to.
- No migration. No payment or checkout logic was touched. Tests: 320, unchanged.

## Provider treatment forms and the real questionnaires (added 2026-12-01, branch `treatment-forms-questionnaires`)
- **Source PDFs are git-ignored** (`client-assets/`, which also holds client data). Both documents are parsed
  by `scripts/parse-clinical-pdfs.js` into committed JSON, so the wording in the app is the documents' own:
  `pdftotext -layout "<pdf>" out.txt` then `node scripts/parse-clinical-pdfs.js forms.txt quest.txt`.
  It refuses to write unless it finds 11 forms with 4 record sections each and 11 questionnaires.
- **The 11 provider forms** (`src/lib/treatmentForms.js` + `treatmentForms.data.json`). Every form shares one
  skeleton, exactly as the PDF prints it: client and session header, the photo checkboxes, **four form-specific
  free-text sections**, the mapping box, the response checkboxes, aftercare and the sign-off. Only the four
  section labels differ per form, which is why the data file holds just those.
  **The body diagram is a text box**, as asked: `treatmentMapping` is a TEXTAREA and keeps the PDF's hint
  ("Mark sites, dose or depth; identify side"). There is no canvas anywhere.
  The PDF titles five pages differently from the agreed names (Sculptra / PLLA, Chemical peel, O-Shot / PRP,
  P-Shot / PRP, Medical weight management); `pdfTitle` keeps the original and `name` is the agreed one.
- **TreatmentForm table** (migration `20261211090000_treatment_forms`, additive, one table). Attaches to the
  booking, the patient (`memberId`) and the specialist. **`@@unique([bookingId, formType])` is what makes
  "once per booking per form type" real**: a repeat save hits P2002 and is reported as already saved, so two
  saves sent together cannot both land. `createdById` records who typed it, which may be Staff.
- **Access rules live in two pure functions** (`canSee` / `canEdit` in `src/lib/treatmentFormService.js`) so
  they are tested without a database: Super Admin and Staff see everything; **a specialist sees only their own**
  and is the **only one who may edit** their own record. Staff and the Super Admin can read and print but never
  rewrite a clinical record. The scoping is a database filter (`scopeFor`), so another specialist's rows are
  never fetched in the first place, and a record the caller may not see answers 404, not 403.
- **CLINICAL DATA, so the same rule as the questionnaires: the list carries no values.** A row is name, date,
  treatment, specialist and which form. Values come from `GET /api/treatment-forms/:id` alone.
- **Where it appears.** `public/admin/treatment-form.js` is one shared widget mounted on the specialist portal
  booking view (`my-booking.html`) and the staff and admin booking view (`sessions.html`): a Treatment Form
  button, a picker of the 11, then the form. Admin page `treatment-forms.html` (Super Admin, Staff and
  Specialists) lists them with **exactly five columns and only the word "Form" as a link**, filtered by name,
  treatment and date. `treatment-form-view.html` is the print-ready page: logo, patient and details, the
  specialist, date and time, the filled values in the PDF's order, and a Print button.
  **A date of birth is printed as a calendar date, never through `AdminAuth.formatDate`**, which converts to
  clinic time and would shift 1990-01-01 to 31/12/1989.
- **The questionnaire system was NOT redesigned, because it already holds this content.** Each screening
  question becomes a CHOICE question with Yes/No/Unsure, each of the three boxes a long TEXT question, and the
  instruction line becomes `Treatment.formIntro`. `scripts/seed-questionnaires.js` loads them, matched to
  treatments by name; it is a **dry run unless `--apply` is passed**, and a treatment not in its MAPPING is
  never touched, so bespoke questionnaires already in place (the NAD+ one) survive. Answers already given are
  safe either way: `BookingQuestionnaire.formSnapshot` keeps the questions as they were when answered.
- **One treatment covers both the O-Shot and the P-Shot** ("O & P Shot With PRP"), but the PDF has two
  different screenings (one asks about pregnancy and postpartum, the other about prostate and erectile
  function). Only one can be attached, so the O-Shot screening is used and `P_SHOT_PRP` is mapped to nothing.
  **This needs the client's decision: see the report.** Both provider forms exist and are unaffected.
- Tests: `test/treatmentForms.test.js` (10 cases, logic only: the 11 forms, validation, who sees what, who may
  edit, the list filters, no values in a list, and that the unique index is in the migration). 330 passing.
