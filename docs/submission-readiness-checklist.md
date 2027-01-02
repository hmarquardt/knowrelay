# Submission-Readiness Checklist

Last updated: 2027-01-02

## Completed / Verified

- [x] Production deployed from clean `main` through `tools/deploy_production.mjs`; live commit SHA, health, D1/R2 bindings, routes, media range reads, and translation cache verified.
- [x] Core demonstration packages have dedicated full-transcript artifacts with source-language transcriptions and appropriate target-language translations where applicable.
- [x] Existing procedural knowledge, evidence, claims, glossary, uncertainties, and Beyond-the-Transcript data preserved during transcript backfill.
- [x] Full Transcript tab available with original/translated language selection, timestamp seeking, playback highlighting, and honest unintelligible/missing-translation states.
- [x] Original-quality upload is the default; both optional FFmpeg WASM presets remain available with mobile-slow/unhelpful-compression guidance.
- [x] D1 budget reservations reviewed; no outstanding active reservations or reserved balances remain; erroneously charged failed validation reservation released and balances corrected.
- [x] Documentation refreshed: README, deployment runbook, budget policy, security/privacy boundaries, owner coaching guide, methodology/about/help copy.
- [x] Local validation passes: Python tests/lint/schema/secret scan, app typecheck/build/tests, Worker typecheck/tests.

## Remaining Manual Tests Before Submission

- [ ] **Google sign-in and account lifecycle:** sign in with a real Google account in a fresh browser, verify starter credit, private library isolation, and sign-out.
- [ ] **Mobile real-device upload:** upload an MP4/MOV from iOS/Android using default original quality, verify pause/resume, progress, and draft review. Optionally test local FFmpeg optimization and confirm the mobile-device warning.
- [ ] **Full Transcript UX:** on desktop and mobile, open Full Transcript on each core package, seek segments, toggle original/translated language where available, confirm synchronized highlighting, and verify Beyond the Transcript still works.
- [ ] **Human transcript/translation spot-check:** bilingual reviewer checks the Portuguese grafting transcript/translation and confirms unintelligible/silent handling on pottery and origami packages.
- [ ] **Unscripted Live coaching test:** owner completes one real origami session with camera/mic, confirms advisory labels, learner-confirmed completion, stop/cleanup, and budget settlement.
- [ ] **Admin dashboard:** sign in as administrator, verify overview counts, ledger, reservation list, pause/resume inference, and user credit adjustment.
- [ ] **Publish/private/delete workflow:** save a draft privately, publish it with attribution confirmation, verify public access, then delete a test package and confirm cleanup.
- [ ] **Accessibility/browser pass:** keyboard-only navigation and screen-reader labels on Home, Library, Studio/Full Transcript, Practice, Create, Help dialog, and mobile menu; spot-check Chromium/Safari/Firefox.
- [ ] **Analytics and legal pages:** confirm CFLab Analytics events, Privacy/Terms contact links, and final repository visibility/license decision.
- [ ] **Billing confirmation:** compare D1 conservative estimated spend against Google AI Studio / Google Cloud billing and record any discrepancy.
- [ ] **Final demo recording:** capture a concise end-to-end walkthrough showing original-quality upload, extraction, Full Transcript, Beyond the Transcript, practice, and optional Live coaching.
