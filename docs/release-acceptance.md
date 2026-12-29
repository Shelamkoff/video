# Release acceptance

Status: **Not accepted for release.** This is a finite acceptance register for the implemented and documented feature scope, not a feature-expansion roadmap. No release or package publication is authorized by this document.

## Verified baseline

- [CI on 583aa64](https://github.com/Shelamkoff/video/actions/runs/52564702712) passed 1,307 tests on each of Node 20, 22 and 24. Chromium passed 95 tests, Firefox and WebKit 74 each. Node 24 detected all 561 targeted mutations. [View coverage](https://github.com/Shelamkoff/video/actions/runs/52564702549) passed 67 cases.
- [CI on bf2e5cd](https://github.com/Shelamkoff/video/actions/runs/52560294071) passed 1,280 tests on each of Node 20, 22 and 24. Chromium passed 95 tests, Firefox and WebKit 74 each. Node 24 detected all 550 targeted mutations. [View coverage](https://github.com/Shelamkoff/video/actions/runs/52560294017) passed 67 cases and [WebKit stability](https://github.com/Shelamkoff/video/actions/runs/52560294073) passed 150.
- [CI on a791c44](https://github.com/Shelamkoff/video/actions/runs/52557125643) passed 1,257 tests on each of Node 20, 22 and 24. Chromium passed 94 tests, Firefox and WebKit 73 each. All 538 targeted mutations were detected. [View coverage](https://github.com/Shelamkoff/video/actions/runs/52557125735) ran 66 cases successfully.
- On 397f0a7, [repeated WebKit checks](https://github.com/Shelamkoff/video/actions/runs/52556574055) passed all 150 cases. [Native lifecycle checks](https://github.com/Shelamkoff/video/actions/runs/52556573931) retained zero of 325 tracked objects after 24 managed sessions in each run.
- [CI on 7987e7f](https://github.com/Shelamkoff/video/actions/runs/52550578294) passed on Node 20, 22 and 24, Chromium, Firefox and WebKit. [Node 24](https://github.com/Shelamkoff/video/actions/runs/52550578294/job/162591522979) passed 1,234 tests and detected all 533 targeted mutations. Coverage reached 99.89% of lines, 94.74% of branches and 96.79% of functions.
- The [full audit on 09982c0](https://github.com/Shelamkoff/video/actions/runs/48783390558/job/150216277861) reported 42 source files across all 12 shards. Of 19,192 valid mutations, 11,422 were killed, 1,337 timed out and 6,433 survived. The resulting 66.48% fell short of the 90% target. The [audit on 397f0a7](https://github.com/Shelamkoff/video/actions/runs/52556573951) targets 45 files and predates the shared position storage module.
- Revision [f106130](https://github.com/Shelamkoff/video/commit/f1061307f3db7cc9d020cb6786a3097be2247ca9): [CI 48779740622](https://github.com/Shelamkoff/video/actions/runs/48779740622), 1112/1112 Node tests, 521/521 targeted mutants; line 99.93%, branch 94.69%, function 96.64% (Node coverage). Node 20/22/24 and Chromium, Firefox, WebKit passed. Demo and browser view execution coverage passed.
- Cast admission fix [d62a181](https://github.com/Shelamkoff/video/commit/d62a18151b199b5aa6f320d30941eee969443a39): 23 new contract tests, 20/20 Cast targeted mutants verified in a focused V8 harness.
- Vimeo overlapping-load fix [8d7b75a](https://github.com/Shelamkoff/video/commit/8d7b75aec0073c04dead827e289782de761c971f): eight new contract tests, 18/18 Vimeo targeted mutants verified in a focused V8 harness.
- The focused checks are not a substitute for the full CI of the final candidate.

## Acceptance gates

| ID | Gate | Status and required evidence |
| --- | --- | --- |
| A1 | Public API and package | Open for final candidate. All Node 20/22/24 tests, public/SDK type checks and npm package smoke must pass. Preserve existing behavior and capabilities; no silent API or dependency changes. |
| A2 | Browser contracts | Open for final candidate. Chromium, Firefox and WebKit pass without retries used to hide product defects. View execution evidence and accessibility contracts are reviewed separately from Node coverage. |
| A3 | Adapter lifecycle and concurrency | Cast and Vimeo tests cover receiver changes, track discovery, dispatched command results and cleanup. Native, HLS.js and Shaka tests cover teardown during track and quality changes, source replacement, subscription registration and cleanup failures. Confirm final CI. Reopen source, session, preload, recovery or observer cleanup only for a reproducible defect. |
| A4 | Targeted mutation and coverage | Open for final candidate. Detect all targeted mutations and inspect uncovered branches. Aim for at least 90% branch coverage per core module. At 7987e7f Node measured 93.52% for ads/linear.js and 96.88% for ads/playlist.js. Keep behavioral assertions and inspect browser coverage separately. |
| A5 | Source-wide mutation baseline | Open. Execute all tracked src JavaScript files against the entire Node test suite; all shard reports must be present and complete. Review survivors, invalid and ignored outcomes. Use the existing 90% score target; a lower baseline is not release acceptance. Browser-only survivors require actual browser contract checks, not removal from the mutation scope. |
| A6 | Performance and resource retention | Open for final candidate. Run Native lifecycle retention, WebKit media transition stability and browser view execution coverage workflows. Compare repeatable media lifecycle and retained resources with the existing baseline; inspect regressions in polling, diagnostic and SDK read counts. Record reproducible measurements and any known environment limits. No performance guarantee without evidence. |
| A7 | External provider acceptance | Open. Repeat external IMA, DAI VOD and DAI live playback tests on the candidate. Keep external SDK failures explicit; see below. |
| A8 | Documentation and publication | Open. Verify README, examples, public declarations, packaged files and demo against the same candidate SHA. Publish only after explicit release authorization. |

## Full mutation execution

The Full mutation audit workflow deterministically partitions every tracked src JavaScript file into up to 12 disjoint groups, balanced by source size. Each group uses Stryker with the complete Node suite, no excluded mutators or source files. Four groups may run concurrently, with two mutation workers per group. These are execution limits, not scope limits. A missing, incomplete or timed-out shard is not a successful source-wide audit. The workflow retains individual JSON/HTML reports and a consolidated JSON summary. The global score uses total detected/valid mutants, not an average of group percentages. Compile/runtime errors and ignored mutations remain visible; pending and missing results invalidate the summary. Stryker counts timeouts as detected; inspect suspicious timeout and error patterns rather than treating them as proof of test quality.

The summary step writes the JSON and job summaries before it fails an incomplete audit or a global score below 90%. It compares the unrounded score to the target. The per-file table lists the largest numbers of surviving and uncovered mutations first and shows timeouts separately.

The source-wide audit uses the full Node test suite, including tests for browser-dependent modules. Playwright runs separately. Investigate browser-dependent survivors against the browser contracts and record the counts and candidate SHA before further changes.

References: [Stryker configuration](https://stryker-mutator.io/docs/stryker-js/configuration/), [mutant states and metrics](https://stryker-mutator.io/docs/mutation-testing-elements/mutant-states-and-metrics/).

## External evidence and limitations

- [External SDK checks on 583aa64](https://github.com/Shelamkoff/video/actions/runs/52564702841/job/162640765906) passed both lifecycle checks and Vimeo playback through the adapter and the direct SDK. YouTube reported `LOGIN_REQUIRED` and code 150 in both playback tests. Retest both paths with authorized embeddable inventory in a supported environment.
- [ClearKey on bf2e5cd](https://github.com/Shelamkoff/video/actions/runs/52560294004) passed in Chromium and Firefox. The WebKit runner did not expose native EME. Verify the supported Safari environment before claiming compatibility.
- Physical Cast and AirPlay receivers still need hardware verification. Local tests cover command admission, route selection and cleanup with simulated receivers.
- [IMA](https://github.com/Shelamkoff/video/actions/runs/52556573953), [DAI VOD](https://github.com/Shelamkoff/video/actions/runs/52556573889) and [DAI live](https://github.com/Shelamkoff/video/actions/runs/52556574006) passed on 397f0a7. Repeat these tests on the final candidate.
- DAI native-only HLS, Pod Serving and service-specific live ad seeking are outside the currently documented supported modes. Do not add them as silent release requirements.

## Closure rule

Record the final candidate SHA and links to completed checks for each gate. Classify open findings as reproducible product defects, missing evidence, environment failures or documented out-of-scope capabilities. Fix contract defects with regression tests first; never weaken tests to obtain a pass. Review external limitations with the maintainer before release: they may require a supported-environment retest or an explicit accepted scope limitation. Once all required gates pass and external limitations are explicitly accepted, stop expanding this audit. No arbitrary readiness percentage is inferred from coverage.
