# Snapshot binding: verification and visible states

WDS-270 implements fail-closed external Blast, Flow and Timeline overlays.
This is static snapshot consistency and exact typed attachment, not authenticated attestation or runtime verification.

## Post-review revision

Base `5a3908877167a5b8d313479675b9ae09e1e4f40b`; feature branch `feat/snapshot-binding-certificate`, PR #4.
Owner authorized handling feedback and requesting review again after the earlier bounded hold.
This revision reconciles every supplied certificate assertion across graph, slice and certificate-only exports.
It rejects explicit null/array/invalid sibling certificates in all six adapters without erasing legitimate partial flat provenance.
A concrete slice export resolves attachment on the exported slice; certificate-only and graph exports never claim attachment Bound.
Earlier fixes include certificate-copy isolation, typed identity validation and coherent Timeline/Flow controls.

Parent-executed checks:
- Typecheck, lint/CSP, link check and production build pass; all **59 tests** pass.
- Review6308920292's complete-flat plus matching partial-wrapper compatibility case now passes in either wrapper order; independent reproducer **8/8** and additional six-adapter source checks **452/452** pass. Sole/complementary partials never synthesize a certificate; malformed explicit assertions and conflicting metadata remain refused.
- Final adapter/test SHA256: `9869ecb275e26e671752d6269aba67215d5752fa4425bbf2418b60df11160522` / `4daf13167ff4112beaaf9364bcb8f64a721435134cf1a1f9fe6d62becbe15cbc`.
- New independent desired-contract matrix: **134/134 pass**.
- Additional independent source-and-bundle matrix: **746/746 pass**, rerun by parent.
- Real Chromium component acceptance: **18/18 pass**, zero page/console/CSP errors.
- Full strict-CSP/Trusted Types E2E passes, including intentional worker-blocking fallback and headless exports.
- Original three uncertified-overlay and four adapter regressions pass.
- Fresh read-only review found no remaining scoped production blocker.

The older 86-case external oracle reports83passes/3reason-precedence failures.
Those three expect `no_matching_units` even when a conflicting cached certificate is also supplied.
The required all-assertions-first contract correctly returns Unbound `repository_mismatch` instead.
Independent review reproduced this distinction with genuine matching, conflicting and stale results and their clones.
Matching certificates on a slice without the unit still return `no_matching_units`.
The old oracle was retained unchanged; its failure is not hidden or described as86green cases.

Historical screenshot source SHA256 at `f94838f` (retained captures, not recaptured for the adapter-only compatibility correction). The component source is unchanged; the full rebuilt E2E and18browser cases above were rerun on the corrected adapter:

Runtime source SHA256 at capture:
- Exporter: `91827867ecf21a91da8f092bc82203ba1dc744b96cc9eba3cc7f36627129d67f`.
- Adapter: `bac57e032a532fa7e9639252ddebe919e5ec53fb7b3b513562fe1d60f9c33035`.
- Component: `b5dcf01d39e177204f23c41cac7eb451f4f6c1f684da20a340448c49c39bacb4`.
- Focused tests: `06959728745efd2da2320d382ca242022f1db4f2922ac25d865c39623f0cb94a`.

## Real component screenshots — explicitly synthetic inputs

These are actual `<canopy-map>` renders, not mocked boards or evidence of real application provenance.
The Blast demo uses a separate five-unit synthetic fixture; the Timeline capture uses two synthetic units and commits.
The real Thicket fixture is never retrofitted with invented certificates.
All viewports are native DPR1,1000px high, after fonts load; PNG dimensions are verified.
Representative captures were visually inspected at all four widths.
Mobile canvas panning and horizontally scrollable raw Markdown do not imply all graph cards or long source lines fit at once.

- Refreshed Blast Bound: [1440](images/synthetic-bound-1440.png), [960](images/synthetic-bound-960.png), [640](images/synthetic-bound-640.png), [390](images/synthetic-bound-390.png).
- Refreshed Blast Unbound: [1440](images/synthetic-unbound-1440.png), [960](images/synthetic-unbound-960.png), [640](images/synthetic-unbound-640.png), [390](images/synthetic-unbound-390.png).
- Timeline Bound with open export: [1440](images/synthetic-timeline-bound-1440.png), [960](images/synthetic-timeline-bound-960.png), [640](images/synthetic-timeline-bound-640.png), [390](images/synthetic-timeline-bound-390.png).
- Timeline keyboard-scrubbed to absent unit, Unbound with refreshed export: [1440](images/synthetic-timeline-unmatched-1440.png), [960](images/synthetic-timeline-unmatched-960.png), [640](images/synthetic-timeline-unmatched-640.png), [390](images/synthetic-timeline-unmatched-390.png).
- [Timeline PNG hashes, bundle hash and actual binding/export/focus receipts](images/timeline-feedback-evidence.json).

Actual End-key range interactions retain focus on the replacement slider after commit.
The unmatched window has zero Timeline highlights and copyable Markdown reports `no_matching_units`.
Capture assertions report zero page/console/CSP errors; Blast Unbound has zero focus/dim marks.
A capture-fixture header initially lacked UTF8 metadata; it was corrected and all Timeline captures rerun.
No separate axe audit is claimed for these Canopy captures.

## Remaining review and publication gates

Legacy graphs remain explorable but external overlays need complete matching evidence.
Derived/proposed graphs do not inherit extraction certificates.
Woods Map emitters without certificates are not certified by this Canopy-only change.
Missing, invalid or contradictory evidence never becomes positive binding; runtime remains Not checked.
The optional full-JSON-schema-validator test nit is deferred: no new dependency was added, and existing dialect2020-12 tests remain.
This is not a claim that the hand-written test helper substitutes for a complete consumer-schema conformance suite.
New exact-head hosted CI and formal re-review are separate gates after signed feature push.
Merge, main push, tags, releases, package or advisory publication remain owner-controlled.
