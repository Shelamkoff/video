# Release acceptance

Status: **Not accepted for release.** This is a finite acceptance register for the implemented and documented feature scope, not a feature-expansion roadmap. No release or package publication is authorized by this document.

## Verified baseline

- Revision [f106130](https://github.com/Shelamkoff/video/commit/f1061307f3db7cc9d020cb6786a3097be2247ca9): [CI 48779740622](https://github.com/Shelamkoff/video/actions/runs/48779740622), 1112/1112 Node tests, 521/521 targeted mutants; line 99.93%, branch 94.69%, function 96.64% (Node coverage). Node 20/22/24 and Chromium, Firefox, WebKit passed. Demo and browser view execution coverage passed.
- Cast admission fix [d62a181](https://github.com/Shelamkoff/video/commit/d62a18151b199b5aa6f320d30941eee969443a39): 23 new contract tests, 20/20 Cast targeted mutants verified in a focused V8 harness.
- Vimeo overlapping-load fix [8d7b75a](https://github.com/Shelamkoff/video/commit/8d7b75aec0073c04dead827e289782de761c971f): eight new contract tests, 18/18 Vimeo targeted mutants verified in a focused V8 harness.
- The focused checks are not a substitute for the full CI of the final candidate.

## Acceptance gates

| ID | Gate | Status and required evidence |
| --- | --- | --- |
| A1 | Public API and package | Open for final candidate. All Node 20/22/24 tests, public/SDK type checks and npm package smoke must pass. Preserve existing behavior and capabilities; no silent API or dependency changes. |
| A2 | Browser contracts | Open for final candidate. Chromium, Firefox and WebKit pass without retries used to hide product defects. View execution evidence and accessibility contracts are reviewed separately from Node coverage. |
| A3 | Adapter lifecycle and concurrency | Cast and Vimeo fixes implemented; confirm final CI and remaining lifetime checks, including already-dispatched acknowledgement semantics. Review source/session/preload/recovery/observer cleanup once; only reopen for a reproducible defect. |
| A4 | Targeted mutation and coverage | Open for final candidate. All targeted mutants killed; inspect uncovered meaningful branches. Aim for at least 90% branch coverage per core module; prior Node branch coverage: ads/linear.js 89.22%, ads/playlist.js 89.66%. Do not add vacuous assertions, alter or remove functionality, or count browser-only code as verified by Node coverage. |
| A5 | Source-wide mutation baseline | Open. Execute all tracked src JavaScript files against the entire Node test suite; all shard reports must be present and complete. Review survivors, invalid and ignored outcomes. Use the existing 90% score target; a lower baseline is not release acceptance. Browser-only survivors require actual browser contract checks, not removal from the mutation scope. |
| A6 | Performance and resource retention | Open for final candidate. Run Native lifecycle retention, WebKit media transition stability and browser view execution coverage workflows. Compare repeatable media lifecycle and retained resources with the existing baseline; inspect regressions in polling, diagnostic and SDK read counts. Record reproducible measurements and any known environment limits. No performance guarantee without evidence. |
| A7 | External provider acceptance | Open. Repeat external IMA, DAI VOD and DAI live playback tests on the candidate. Keep external SDK failures explicit; see below. |
| A8 | Documentation and publication | Open. Verify README, examples, public declarations, packaged files and demo against the same candidate SHA. Publish only after explicit release authorization. |

## Full mutation execution

The Full mutation audit workflow deterministically partitions every tracked src JavaScript file into up to 12 disjoint groups, balanced by source size. Each group uses Stryker with the complete Node suite, no excluded mutators or source files. Four groups may run concurrently, with two mutation workers per group. These are execution limits, not scope limits. A missing, incomplete or timed-out shard is not a successful source-wide audit. The workflow retains individual JSON/HTML reports and a consolidated JSON summary. The global score uses total detected/valid mutants, not an average of group percentages. Compile/runtime errors and ignored mutations remain visible; pending and missing results invalidate the summary. Stryker counts timeouts as detected; inspect suspicious timeout and error patterns rather than treating them as proof of test quality.

This is a source-wide **Node-test** mutation baseline. It includes the view and other browser-dependent sources but does not execute Playwright for every mutation. Browser contract verification and follow-up investigation of meaningful browser survivors are still required. A completed workflow with a score below the target supplies a baseline, not a release pass. Report counts and candidate SHA before any further changes.

References: [Stryker configuration](https://stryker-mutator.io/docs/stryker-js/configuration/), [mutant states and metrics](https://stryker-mutator.io/docs/mutation-testing-elements/mutant-states-and-metrics/).

## External evidence and limitations

- YouTube and Vimeo: lifecycle checks passed; [external SDK playback and direct SDK baseline](https://github.com/Shelamkoff/video/actions/runs/48776273661) failed with YouTube code 150 and Vimeo PlaybackError. Do not suppress these errors or mark real playback as validated. Use authorized embeddable inventory and verify against the direct SDK.
- ClearKey DRM: Chromium and Firefox passed; [WebKit](https://github.com/Shelamkoff/video/actions/runs/48683215336) did not expose native EME in the tested environment. Verify supported Safari/receiver environments; do not claim universal DRM support.
- Physical Cast receiver: not verified. Local SDK contract tests are not hardware acceptance.
- Real IMA and DAI VOD/live tests passed on earlier revisions ([IMA](https://github.com/Shelamkoff/video/actions/runs/48426407713), [DAI VOD](https://github.com/Shelamkoff/video/actions/runs/48542859877), [DAI live](https://github.com/Shelamkoff/video/actions/runs/48542859801)). Re-run for the final candidate.
- DAI native-only HLS, Pod Serving and service-specific live ad seeking are outside the currently documented supported modes. Do not add them as silent release requirements.

## Closure rule

Record the final candidate SHA and links to completed checks for each gate. Classify open findings as reproducible product defects, missing evidence, environment failures or documented out-of-scope capabilities. Fix contract defects with regression tests first; never weaken tests to obtain a pass. Review external limitations with the maintainer before release: they may require a supported-environment retest or an explicit accepted scope limitation. Once all required gates pass and external limitations are explicitly accepted, stop expanding this audit. No arbitrary readiness percentage is inferred from coverage.
