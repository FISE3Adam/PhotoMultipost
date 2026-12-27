# Project Roadmap & Tasks

- [x] **1.1 Optimize Postiz Configuration for Fast Startup, Low Overhead & Responsive Operation**
  - **Baseline Measurement & Stack Audit:**
    - Inspect the active Postiz deployment files in this repository (Docker Compose definitions, environment files, reverse proxy/launcher scripts, and any custom Dockerfiles) and identify every running service (app/API/frontend, database, cache/queue/workflow engine, reverse proxy, and optional helper containers).
    - Record baseline cold-start time, warm-restart time, idle RAM/CPU footprint, and UI navigation/save latency before changing anything so every optimization is measurably validated.
  - **Faster Container Startup & Readiness Orchestration:**
    - Replace arbitrary fixed sleep delays or crash-restart loops with fast, lightweight native `healthcheck` probes (short intervals and tight startup grace periods) and explicit `depends_on` (`condition: service_healthy`) ordering so services boot in parallel where safe and start serving as soon as dependencies are truly ready.
    - Keep `localhost` / `127.0.0.1` binding zero-config (no custom hostname resolution delays or unnecessary external DNS timeouts) and provide a single-command launch/stop workflow printing the ready local URL immediately once healthy.
  - **Docker Build, Volume & Windows I/O Optimization:**
    - Enable BuildKit layer caching and separate immutable dependencies/build artifacts from host bind mounts (use named Docker volumes for database data, cache/queue persistence, and dependency/build directories rather than slow Windows cross-filesystem bind mounts where possible).
    - Avoid rebuilding images on startup when only configuration or `.env` values change; keep image tags pinned and remove redundant build stages, heavy dev watchers, or unnecessary rebuild triggers when operating Postiz strictly as a publishing tool.
    - Review container restart policies and log rotation limits (`max-size` / `max-file`) so oversized logs and orphaned containers never degrade disk I/O or boot speed over time.
  - **Runtime Tuning & Reduced Background Overhead:**
    - Run Postiz in optimized production/prebuilt execution mode (not slow uncached dev hot-reload mode) unless actively editing Postiz source code, ensuring fast initial page renders and crisp client responsiveness.
    - Disable unused optional integrations, verbose debug logging, redundant background polling, or non-essential telemetry/analytics services while keeping all required social publishing channels (**Pinterest, Instagram, Facebook, YouTube, TikTok, Reddit**), scheduling jobs, and media uploads fully intact.
    - Tune database and cache/queue memory & persistence settings appropriately for local/container hardware (right-sizing container CPU/memory caps, preventing excessive swapping, and avoiding unnecessary aggressive disk fsync overhead in strictly local non-critical cache containers).
    - Verify local reverse-proxy/app responsiveness: enable HTTP keep-alive, response compression (`gzip`/`brotli`), and static asset caching headers while preserving all existing security and localhost-only protections.
  - **Operational Verification (Zero Regressions):**
    - Confirm faster cold start, warm restart, composer open speed, media upload speed, and save/schedule turnaround compared to baseline.
    - Verify all persisted data (connected social accounts, drafts, scheduled posts, uploaded media) survives container stop/start cycles with zero data loss and zero secret exposure in committed configs.

- [x] **1.2 Smart Close Behavior for Postiz Windows/Modals (Eliminate False Save-Error Popups)**
  - **Root-Cause Audit of Modal/Window Close Guards:**
    - Inspect Postiz's post composer, schedule editor, and modal/drawer close handlers—including the **top-right cross (`×`) button**, **backdrop click**, **`Escape` key handler**, and any **`beforeunload`** listener—to pinpoint why closing triggers a blocking warning/error dialog even when a post is already saved and closing causes no data loss.
    - Check for common false-positive causes: unconditional confirmation modals on close, dirty flags set to `true` on initial mount/editor hydration, stale error/toast states left over from earlier actions, or non-normalized comparisons against rich-text editor markup.
  - **Canonical Dirty-State Snapshot Tracking:**
    - Maintain a single source-of-truth **saved baseline snapshot** representing the last persisted state (populated on initial load of an existing/saved post and refreshed immediately after every confirmed manual save or autosave).
    - Build a normalized comparison payload containing only semantically meaningful editable fields (caption/body text, attached media IDs and ordering, selected social channels/accounts, scheduled date/time, and channel-specific settings/tags/alt text).
    - Normalize benign noise before diffing so false positives cannot fire: strip empty rich-text wrapper markup (e.g., empty `<p></p>` / `<br>`), normalize line endings/redundant editor metadata, sort object keys deterministically, and ignore ephemeral UI states (active tab, preview toggle, focus, cursor position, scroll state, server-updated timestamps).
  - **Smart Close Decision Matrix:**
    1. **Clean / Already Saved (snapshot matches baseline & no failed save):** Clicking `×` (or pressing `Escape`) **closes the window immediately** with **zero** confirmation dialog, warning modal, or error popup.
    2. **Empty / Non-Destructive Windows (blank untouched composer, read-only preview, or settings modal with zero edits):** Clicking `×` closes immediately without prompting.
    3. **Active In-Flight Save / Autosave:** Do **not** flash a false "unsaved/error" popup; reflect a brief non-blocking saving indicator and close automatically once the save resolves cleanly (surface an error only if the save genuinely fails).
    4. **Genuinely Unsaved Local Edits (semantic diff exists vs. baseline) or Real Save Failure:** Display an accurate, plain-language prompt distinguishing *"unsaved changes"* from an actual *"save failed"* error, with clear actions (**Keep editing**, **Save & close**, **Discard & close**).
  - **Baseline Hygiene & Stale Error Clearing:**
    - Immediately update the saved baseline snapshot, reset `isDirty = false`, and clear any stale modal error state whenever a save/autosave succeeds or a post is switched/closed.
    - Ensure modal dismissal resets temporary close-guard listeners cleanly so no orphaned prompt fires on subsequent window opens or route transitions.
  - **Update-Safe Persistence Strategy:**
    - Verify how Postiz is built/deployed in this repository (local source checkout vs. custom Dockerfile vs. upstream prebuilt image). Persist the fix cleanly in source control (fork commit, versioned patch applied during Docker build, or clean custom overlay) rather than editing ephemeral files inside a running container that would be wiped on recreate or update.
  - **Verification Test Matrix:**
    - Open an **already-saved draft/scheduled post** → click `×` immediately → closes silently with **no popup/error**.
    - Edit a post → **save (or wait for autosave)** → click `×` → closes silently with **no popup/error** and saved edits remain intact on reopen.
    - Open a **blank composer** without editing → click `×` → closes silently.
    - Open a post → make a **real unsaved edit** → click `×` → confirmation prompt appears correctly; **Discard** closes without overwriting saved DB state; **Keep editing** preserves edits; **Save & close** saves then closes cleanly.
    - Test keyboard **`Escape`**, clicking **`×`** rapidly, and reloading after **simulated save failure** (genuine error is still surfaced clearly).

part 2 : 

# Project Roadmap & Tasks

- [x] **1.1 Standalone Static Legal Pages Architecture (`Terms of Service`, `Privacy Policy`, `Data Deletion` & `CGU` Hub)**
  - **Dedicated Directly Linkable Routes (Required by OAuth App Reviewers):**
    - Split the existing combined legal page into **three distinct, standalone, directly linkable public URLs** plus keep the existing hub route for backward compatibility:
      - **`/terms-of-service`** — Terms of Service / Conditions d'utilisation & Licence
      - **`/privacy-policy`** — Privacy Policy / Politique de confidentialité (RGPD)
      - **`/data-deletion`** — Data Deletion Instructions (specifically formatted for Meta/Facebook & Instagram, Google/YouTube, TikTok, Pinterest, and Reddit app dashboards)
      - **`/cgu`** (or existing `Licence & CGU` URL) — Preserved as a clean summary/hub page linking directly to the three standalone documents so no previously submitted link breaks.
  - **Crawler-Safe Static HTML (Zero Entry-Gate Blocking):**
    - Render every legal route as **complete static SSG HTML** (`200 OK` on raw `GET` with JavaScript disabled). Ensure the **black language entry gate** and any client-side overlays **never** block or hide legal text from automated app-verification crawlers (Meta, Google OAuth verifier, TikTok, Pinterest, Reddit).
    - Expose localized static routes across all supported languages (`fr`, `en`, `zh`, `he` with `dir="rtl"`), guaranteeing a directly reachable **English** URL for each document (e.g., `/en/terms-of-service`, `/en/privacy-policy`, `/en/data-deletion`) since most platform review teams evaluate English text.
    - Add a concise **Language Precedence Clause**: state that while all translations reflect the same rights and obligations, the **French version governs** in case of legal divergence.
  - **Visual & Technical Consistency:**
    - Style using the site's minimalist invariants (`Google Sans Code`, deep `#000000` text with subtle shadow on the real `nacre` background, balanced `<main>`-to-`<footer>` spacing, zero ad/analytics scripts, and `<meta>` / `<link rel="canonical">` / `hreflang` tags).

- [x] **1.2 Terms of Service Page (`/terms-of-service`) — Multipost Scope & Full Existing Clauses Preserved**
  - **Preserve & Carry Over Existing `Licence & CGU` Content (Update Revision Date from `18 décembre 2026`):**
    - Maintain all existing legal protections verbatim (adapted to the split page structure):
      - **Publisher & Host:** Adam Jouanen, independent photographer established in France; hosting by Cloudflare, Inc., 101 Townsend St, San Francisco, CA 94107, USA — `+1 (650) 319-8930`.
      - **Copyright & IP Protection:** Exclusive IP rights over photographs, visuals, texts, 3D exhibition rooms/models/textures/staging, graphics, and source code under French IP Code (`L111-1`, `L122-4`, `L335-2`), Berne Convention, and WIPO Copyright Treaty; zero implied license upon viewing.
      - **Third-Party Credits & Exceptions (Crucial Licensing Notice):** Keep explicit exclusion and attribution for `"Abalone nacre"` by Mauro Cateb (Wikimedia Commons, **CC BY-SA 3.0**, adapted texture shared under the same license), Poly Haven **CC0** public-domain 3D scans (walls, floor, concrete, velvet), and add a clear reference to **collaborating artists' music/audio works** credited via the `Collaborations` section (remaining their respective IP where licensed/co-authored).
      - **Prohibited Uses & AI/TDM Opt-Out:** Preserve all 7 existing prohibitions, including strict opt-out from text/data mining & AI/ML training (`L122-5-3` CPI & Directive `(UE) 2019/790` Art. 4(3), backed by `robots.txt` and `TDM-Reservation` header), no hotlinking/framing, no NFTs/resale, no scraping, no commercial use, and no removal of metadata/credits.
      - **Permitted Uses & Licensing:** Personal/private non-commercial viewing, sharing links, short quotation with `"© Adam Jouanen"` credit and source link (`L122-5` CPI); written case-by-case licenses for press/editorial/commercial use, exhibitions, and prints.
      - **Anti-Spam, Platform Compliance, Liability, External Links & Governing Law:** French law and courts (subject to mandatory consumer protections).
  - **Expanded Personal Multipost & Variants Scope Clause (New Explicit Requirement):**
    - Explicitly cover **the multipost application and all its variants, forks, instances, and related automation tools created by Adam Jouanen** (*« l'application multipost et toutes ses variantes créées par Adam Jouanen »*) across **Pinterest, Instagram, Facebook, YouTube, TikTok, and Reddit**.
    - Clearly state all three core operational boundaries:
      1. **Strictly Personal Publishing Pipeline:** The application and its variants are built solely to manage Adam Jouanen's own content publishing workflow across his official social media accounts (scheduling/cross-posting his own original work and genuinely responding to interactions or contacting peers in the same field—never mass spam, artificial engagement, or third-party posting).
      2. **Restricted Access (No Public Users):** The application is **not** offered as a public service, commercial product, or open SaaS; **no user outside Adam Jouanen and his very close trusted circle** (e.g., strictly authorized collaborators/helpers explicitly designated by Adam Jouanen via each platform's official developer/test-user role system, never via shared passwords) will use the application for the foreseeable future.
      3. **No Warranty / Right to Restrict & Future Update Notice:** Clarify that the app is provided internally `"as is"`, access may be revoked at any time, and if public access were ever introduced in the future, updated Terms and Privacy Policy would be published prior to onboarding any external user.

- [ ] **1.3 Privacy Policy Page (`/privacy-policy`) — Minimal Necessary Data, RGPD & Platform App-Review Clauses**
  - *Remaining (owner input):* Pages written and live. Still needed: a public contact e-mail address (`directContactEmail` is empty, so no address is shown); confirmation that Postiz runs on a computer in France, and whether any backup leaves the EU (the page does not mention backups yet).
  - **Preserve All Existing GDPR Clauses:**
    - Controller: Adam Jouanen (EU Regulation 2016/679 RGPD & *Loi Informatique et Libertés*).
    - **Website Data & Subprocessors:** Contact form fields (name, email, subject, message, optional project/photo/print selection) sent via **FormSubmit** (Devro LABS) with **Cloudflare Turnstile** anti-spam when active; technical connection logs processed by **Cloudflare**; zero advertising/analytics cookies or tracking pixels (strictly language preference, brief local technical indicators, and necessary image-protection technical cookie).
    - **EU/International Transfers:** Cloudflare, Inc. (US) EU–US Data Privacy Framework certification; explicit transparency that FormSubmit does not disclose server location (so non-EU transfer may occur, offering direct social DM as an alternative).
    - **Photographed Persons (*Droit à l'image*):** Clear fast, good-faith removal/blurring request process via Contact form or direct privacy channel.
    - **Retention & Rights:** Messages kept max **3 years** after last contact (CNIL recommendation); accounting/tax records (contracts, invoices for prints/licenses) kept **10 years**; rights of access, rectification, erasure, restriction, portability, and objection answered within **1 month**, plus right to lodge a complaint with the **CNIL**.
  - **Strict Data Minimization & Restricted-Scope Clause (Multipost & All Variants):**
    - Explicitly state that **only the strictly necessary information** (minimal profile identifiers, authorized account IDs, original media/captions queued for publication, basic post metrics, and inbound comments/DMs strictly linked to Adam Jouanen's posts) is accessed, processed, or stored by the multipost application and all its variants.
    - Explicitly affirm: zero storage of unrelated user profiles, zero secondary exploitation, zero advertising/profiling/AI training, zero resale/rental/sharing outside strictly necessary technical subprocessors, and restricted internal use solely by **Adam Jouanen and his very close trusted circle** via official OAuth permissions.
  - **Additional Mandatory Technical & Legal Privacy Disclosures:**
    - **OAuth Token Security & Least-Privilege Storage:** Document that OAuth access/refresh tokens are requested with **minimum required scopes**, stored securely on isolated private infrastructure (encrypted at rest where supported, never exposed to client browsers or public Git repositories), rotated/revoked immediately upon disconnect or end of use, and protected by access controls; add a brief **personal-data breach notification commitment** (notifying CNIL/affected individuals where legally required under RGPD Art. 33–34).
    - **Exact Subprocessor & Hosting Transparency (Multipost / Postiz Backend):** Add a concise subprocessor table/list specifying **where** the multipost/Postiz instance, database, and temporary media/logs are hosted (e.g., private self-hosted hardware/local container in France/EU vs. named VPS provider + country/region) and confirm whether any scheduled-post backups leave the EU.
    - **Minors Clause:** Explicitly state that neither the portfolio nor the multipost application targets children under **13** (US/global automated scanners) or **16** (French digital consent threshold under RGPD/CNIL), and that any data inadvertently submitted by a minor is deleted promptly upon notice.
    - **Direct Contact Email / Privacy Channel (Crucial Reviewer Check):** Display a plain, readable contact email address (e.g., a dedicated alias like `contact@…` or `privacy@…` alongside the Contact form) because automated verification bots (Google, Meta, TikTok, Pinterest) frequently reject legal pages relying solely on an interactive JS form.

- [x] **1.4 Standalone Data Deletion Instructions Page (`/data-deletion`)**
  - Provide a dedicated, crisp, HTTP `200 OK` instruction page covering **both** deletion paths:
    1. **Direct Request to Adam Jouanen:** Clear steps (via direct email, Contact form with subject `"Other"` / `"Données personnelles"`, or DM on the relevant platform indicating account handle/email) → complete deletion of all locally held data (messages, cached comments, request tracking, temporary media) within **30 days** with written confirmation (retaining solely legally mandated tax/accounting invoices).
    2. **Immediate Self-Service Revocation per Platform:** Plain step-by-step revocation instructions directing users to each platform's own connected-app / security settings (**Meta / Facebook & Instagram**, **Google / YouTube**, **TikTok**, **Pinterest**, and **Reddit**) plus reminding them that platform-resident data follows each platform's own privacy policy.
  - Note clearly whether Meta App Dashboard uses the **Data Deletion Instructions URL** (`/data-deletion`) or requires a signed JSON **Data Deletion Callback URL** (instructions URL suffices when users do not log into a public database via Facebook Login; flag the callback endpoint only if third-party public login is ever added).

- [ ] **1.5 Platform-Specific & French Statutory Compliance Checklist**
  - *Remaining (owner input):* Clauses written and live. Legal form, SIRET and VAT mention are still empty in `site-config.json` (`legal.meta.publisher`); the status line stays hidden until legal form and SIRET are both filled in.
  - **YouTube / Google API Services (Required Verbatim Attestation):**
    - Explicitly cite adherence to the **YouTube Terms of Service**, **Google Privacy Policy**, and the **Google API Services User Data Policy, including the Limited Use requirements** (exact phrase expected by Google OAuth verification).
    - Include a clear Google security-settings revocation pointer for connected Google/YouTube permissions.
  - **Meta (Facebook & Instagram):**
    - Cite compliance with **Meta Platform Terms** and **Instagram Terms of Use**; explicitly state zero profiling, zero ad targeting, zero third-party resale, dedicated `/data-deletion` URL, and confirm **only** authorized admin/developer/test roles access the app.
  - **TikTok:**
    - Cite **TikTok Developer Terms**; clearly disclose Content Posting scope (uploading/scheduling Adam Jouanen's own short-form video/photo works strictly to his own profile), zero automated engagement farming, and immediate revocation path.
  - **Pinterest:**
    - Cite **Pinterest Developer Guidelines**; specify publishing strictly to Adam Jouanen's own boards/pins, respecting rate limits, and prompt deletion of any cached API data upon token revocation.
  - **Reddit:**
    - Cite **Reddit Data API Terms** & Responsible Builder expectations; state non-commercial personal publishing usage, transparent app User-Agent identification, strict rate-limit compliance, and zero AI/ML dataset extraction.
  - **French LCEN (`Mentions légales`) & Future E-Commerce Readiness Check:**
    - Complete mandatory **LCEN (Loi pour la confiance dans l'économie numérique)** fields: publication director (*Adam Jouanen*), publisher status (note: if acting professionally/invoicing prints or commissions, display **SIRET**, legal status such as *artiste-auteur* / *micro-entrepreneur*, and applicable VAT mention — e.g., *TVA non applicable, art. 293 B du CGI* if eligible; if operating privately, note the legal option to disclose residential address strictly via the host under LCEN Art. 6-III-2).
    - Add a concise **optional note** flagging that whenever **direct online print checkout** goes live later, separate **CGV** (*Conditions Générales de Vente*: unit/shipping prices, delivery timelines, legal warranties, withdrawal right & bespoke-edition exceptions, consumer mediator info) will be added cleanly alongside `Terms of Service`.

- [x] **1.6 Single-Row Mobile Footer, `site-config.json` & Admin Panel Integration**
  - **Footer Layout Invariant (`390x844` Single Row):**
    - Preserve the strict single horizontal baseline rule on mobile phones (`© 2026 Adam Jouanen`, `Collaborations`, legal link(s), and `fr / en / cn / he` switcher).
    - Because adding 3 separate long labels (`Terms of Service`, `Privacy Policy`, `Data Deletion`) + `Collaborations` + `Contact` + `Instagram` + copyright + 4 language toggles will overflow `390px` in `Google Sans Code`, keep **one compact footer trigger** (`Licence & CGU` / `Legal` linking to the `/cgu` hub containing prominent links to `/terms-of-service`, `/privacy-policy`, `/data-deletion`) on mobile—and optionally display compact direct `Terms` / `Privacy` links cleanly on desktop (`>= 1024px`) **only if** footer alignment stays crisp and minimal.
    - Keep the **homepage** clearly exposing legal links (Google OAuth verification checks that the Privacy Policy link is reachable directly from the app's public homepage).
  - **Editable Legal Content (`site-config.json` & Dev Admin Panel):**
    - Store legal metadata (`lastUpdated`, `directContactEmail`, `hostingLocation`, `multipostBackendInfo`, `authorizedPlatforms`, and localized sections `fr`/`en`/`zh`/`he`) inside `site-config.json` so edits propagate across `/cgu`, `/terms-of-service`, `/privacy-policy`, and `/data-deletion` simultaneously via the dev-only Admin Panel (zero duplication drift).

- [ ] **1.7 App-Review Readiness & Technical Verification**
  - *Checked on the live site (2026-12-27):* every legal page in fr / en / zh / he answers `200` as full HTML without JavaScript, with the app name and platform clauses; `X-Robots-Tag` and `TDM-Reservation` active; Hebrew right-to-left; single-row footer at `390x844`.
  - *Remaining:* (1) the live contact form still ships `REPLACE_WITH_FORMSUBMIT_ALIAS`, so its messages cannot be delivered: set `PUBLIC_FORMSUBMIT_ALIAS`, or the Turnstile relay (`CLOUDFLARE.md` section 4), and redeploy; (2) compare the app names in the OAuth consoles with "multipost": the homepage does not contain that name, `/cgu` does.
  - Verify with raw non-JS HTTP requests (`curl`) that `/terms-of-service`, `/privacy-policy`, `/data-deletion`, `/cgu`, and `/en/...` return `200 OK` full static HTML text containing the exact app name (*"multipost"* and all variants), `"Adam Jouanen"`, direct contact channel, and platform-specific disclosures.
  - Verify **exact naming consistency** between every OAuth developer console (Pinterest, Meta, Google, TikTok, Reddit), the homepage title/footer, and the legal pages.
  - Confirm `X-Robots-Tag: noai, noimageai` and `TDM-Reservation: 1` remain active without blocking legitimate app-review bots, verify all official external policy URLs return valid HTTP status codes before publishing, verify Hebrew RTL rendering (`dir="rtl"`), verify single-row mobile footer alignment at `390x844`, and confirm clean `npm run build` output.
  - *Legal sanity note:* Treat the drafted clauses as a structured implementation checklist and have any final statutory disclosures (LCEN status/SIRET, VAT mention, FormSubmit/subprocessor locations, and future CGV) reviewed briefly by a French legal advisor or accountant before commercial print sales launch.