# Spec to preview

**Proposed PIW workflow · Aqua Stone estimator pilot · December 18, 2026**

Aim for two model steps on a clean run. One writer generates the change. A fresh reviewer judges the rendered result. PIW runs the checks, drives Playwright and returns a working Vercel preview URL for the branch.

## Why one writer

The [December 17 Grok Build audit](https://github.com/skchaudr/grok-build/blob/7618d108ce4295937897c05451b91450aeb8892d/evidence/2026-12-17-run-slices-agent-audit.md) recorded 265 seconds generating two decisions slices and 671 seconds integrating them. A concurrent edit interrupted another run after four builds. The estimator shares state across steps, pricing, results and consultation prefill. Give one writer the known source files and parallelize the checks.

## Run

1. **Prepare.** Start once with the repository, base revision, preview branch, approved reference, source files, checks and browser scenarios. For this pilot, branch `feat/estimator-rework` from `f1a7f638`. Read the [spec](https://github.com/skchaudr/aqua-stone-studio/blob/f1a7f6380b0c64e4fe19cd4ef9a152a185a47bb6/docs/specs/2026-12-18-estimator-rework.md), [mockup](https://github.com/skchaudr/aqua-stone-studio/blob/f1a7f6380b0c64e4fe19cd4ef9a152a185a47bb6/docs/specs/2026-12-18-estimator-rework-mockup.html), component, tests, pricing, maintenance and project data directly. Skip scouting.
2. **Generate and apply.** Give Fable the assembled context through ACPX. Request the complete source for `ProjectEstimator.tsx`, `ProjectEstimator.test.tsx` and `src/data/estimatorCopy.ts`. PIW writes each file directly. Keep prices in the existing pricing sources and photos in project data. The mockup wins on presentation, including **Start over** beside **Book a Consultation** and the header close button. Omit the demo controls.
3. **Check.** Run `npx vitest run`, `npm run lint` and `npm run build` concurrently inside one PIW action. As soon as the build succeeds, serve it locally and run the Playwright scenarios below.
4. **Review.** Give a fresh vision model paired reference and implementation screenshots in one request. Ask for concrete differences by screen and viewport. Visual findings are advisory. Keep the image pairs for inspection.
5. **Preview.** After automated checks pass and the reviewer reports, commit with co-authorship and push the feature branch. Resolve the Vercel preview for that commit, repeat the browser checks there and return the URL, branch, SHA, check results and visual findings. Sab decides when to merge or go live.

## Use the mockup as the test reference

Playwright is already a project dependency. Serve the reference with its `img/` requests mapped to the matching production assets. The spec branch lacks that sibling image directory. Capture the estimator itself with the approved options on. RexWeb or terminal-browser can show the result alongside the terminal.

- **Results.** Drive both pages with the same choices. Compare amounts, over-budget copy, card order, project links and service links. Use `/?estimate=review` for the site's result matrix. Check that the large pond with a $10k to $25k budget offers a small pond, large fountainscape and medium pondless stream in that order.
- **Full journey.** Open `/?estimate` and intercept `/api/contact` in Playwright before submitting synthetic details. Check the recap, change size and budget, select another estimate and verify scroll position. Consultation prefill must reflect the latest choices while the single captured lead keeps the original ones.
- **Appearance.** Pair desktop and phone views of feature selection, size drawings, contact recap, the over-budget pond, swim and rainwater results without gallery rows, an in-budget result and maintenance. Check photo loading, text contrast, stacking and clipping. Exercise hover, ripple, step transitions and reduced motion separately.

**Reference evidence.** A Chrome probe reached 66 build results and 12 maintenance results. Of those 78 combinations, 13 were over budget and displayed 37 alternative cards in total. Three cases included “Closest to your budget”. The pond gallery rendered three columns at 1440 px and one at 390 px. External assets were blocked for the probe. Photo fidelity, implementation, deployment and end-to-end timing remain unverified.

## Readiness check, December 18

Checked on the Air against `aqua-stone-studio` at `a01ef28` (main) and `f1a7f638` (spec).

- **Base.** `f1a7f638` is on `origin/claude/project-thread-5c6cm0`, one commit ahead of `main`. Its message authorizes a preview branch and forbids a merge to `main`.
- **Browser.** `@playwright/test` 1.59.1 is installed. Its browsers were missing; `npx playwright install chromium` added Chromium revision 1217. Bundled Chromium and system Chrome both load the mockup headless with no page errors.
- **Runner.** `playwright.config.ts` imports `lovable-agent-playwright-config`, which is not installed. Write the scenarios as a Node script that calls `chromium.launch`, like `scripts/verify-production.mjs`. Do not use `npx playwright test`.
- **Images.** Six of the mockup's nine fixed image names match a file under `public/`. The three `gal-*` names and the gallery thumbnails `img/our-${f}-480.webp` have no file with the same name. Write an explicit map before the appearance comparison.
- **Preview.** Vercel posts a GitHub deployment per commit. `gh api "repos/skchaudr/aqua-stone-studio/deployments?sha=<sha>"`, then that deployment's `statuses_url`, gives `environment_url`. The spec commit's preview returned HTTP 200 without a Vercel login.
- **Machine.** `npm run build` is a build, and no build runs on the Air. The Mini has no checkout of this repository and no Playwright browsers. Choose the run machine before the first run.

## Decisions and recovery

| Event                        | Proposed response                                                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Local check fails            | Give the same writer the failures and relevant screenshots for one targeted repair. Rerun affected checks and review the corrected views. |
| Repair still fails           | Preserve the changes and report the remaining defect.                                                                                     |
| Push or preview is uncertain | Check the remote branch and deployment for the commit before repeating any effect. Report the last verified state if unresolved.          |
| Operator cancels             | Stop automatic continuation.                                                                                                              |

Agree on any additional enforcement before adding it. The proposal adds no file or tool caps, source timestamp checks, pixel thresholds, extra approval gates or security reviewers. Disclose inherited PIW and ACPX tool permissions, timeouts and recovery behavior when authoring the definition. Keep the [existing recovery contract](../DESIGN_PHILOSOPHY.md#required-recovery-behavior).

Measure elapsed time from start to verified URL, including generation, checks, visual review, repairs and deployment. The initial 4–10 minute estimate is a hypothesis. Record actual model calls separately from workflow steps.

Run results: [Spec to preview run log](2026-12-18-spec-to-preview-run-log.md).
