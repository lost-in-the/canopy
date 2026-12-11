# Snapshot binding: verification and visible states

WDS-270 implements fail-closed binding of external Blast, Flow and Timeline overlays.
This is static provenance consistency and exact typed identity matching, not authenticated attestation or runtime verification.

## Source and verification

- Base: `5a3908877167a5b8d313479675b9ae09e1e4f40b`; branch: `feat/snapshot-binding-certificate`.
- Source is an uncommitted candidate pending owner signing/push, not a released package.
- Independently executed: typecheck, lint/CSP (zero violations), link check (zero broken), build, all 52 tests.
- Independent original behavior regression: three assertions fail on unchanged base and all three pass on candidate.
- Independent adapter regression: four assertions failed before round-two corrections and all four pass after rebuilding.
- Final native Chromium E2E after round-two corrections: all strict-CSP / Trusted Types gates passed; portal console errors and portal CSP/TT violations both zero; intentional worker-blocking fallback verified.
- Independent read-only review inspected core corrections and final adapter changes; no remaining blocker found within reviewed scope.
- Final adapter SHA-256: `b6cac02bd36dbdd795a2b6078eace92772e57ba88e4f02165b0f676d7ea0abf7`.
- Final regression-test SHA-256: `0d2b8d4348807713fda33975ce5f0589eeb8d5b59ab796e1646e0f8c9a9288e8`.

## Actual component screenshots

The images show the existing `<canopy-map>` component with a deliberately separate **synthetic five-unit fixture**.
They are not evidence of a real application's extraction provenance.
The real Thicket fixture is not retrofitted with invented source certificates.

All eight captures use native Chromium 158.0.8127.107, DPR 1, height 1000 CSS pixels and loaded fonts.
PNG header dimensions match their CSS viewports.
The capture checks saw zero console/page errors, and unbound state retained zero focus/dimmed marks.
Representative captures were visually inspected at all four widths; the new status text remains readable.
The mobile graph is pannable and does not imply every graph card fits simultaneously.
No separate axe audit was executed by the capture helper; do not describe the images as axe certification.

- Bound: [1440](images/synthetic-bound-1440.png), [960](images/synthetic-bound-960.png), [640](images/synthetic-bound-640.png), [390](images/synthetic-bound-390.png).
- Unbound: [1440](images/synthetic-unbound-1440.png), [960](images/synthetic-unbound-960.png), [640](images/synthetic-unbound-640.png), [390](images/synthetic-unbound-390.png).

![Synthetic fixture with static bound overlay](images/synthetic-bound-1440.png)

![Synthetic fixture rejecting stale source state](images/synthetic-unbound-390.png)

## Compatibility and remaining gate

Legacy graphs remain explorable without a certificate, but external overlays remain unbound without complete matching evidence.
Woods Map emitters that lack the new certificate fields are not certified by this Canopy-only change.
Derived/proposed graphs do not inherit the extracted graph's certificate.
Missing, invalid or contradictory evidence is never repaired into a positive binding.
Runtime is explicitly “Not checked.”

Owner signing, authorized push/PR creation, hosted CI, merge and publication are separate gates.
No release, tag or package publication is authorized by these checks.
