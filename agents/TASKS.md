# Project Roadmap & Tasks

- [ ] **1.1 Optimize Postiz Configuration for Fast Startup, Low Overhead & Responsive Operation**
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

- [ ] **1.2 Smart Close Behavior for Postiz Windows/Modals (Eliminate False Save-Error Popups)**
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