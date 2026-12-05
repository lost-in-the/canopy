# Canopy System Map

Edit graph for Canopy: nouns (`objects/`), live movements (`processes/`), hard rules (`_meta/invariants.md`), and change impact (`effects/CONTEXT.md`). Source code in `src/` stays the source of truth; cards cite `path:line` and never copy implementation code.

## Where things live

| Path | What it holds |
|---|---|
| [CONTEXT.md](CONTEXT.md) | How to walk and maintain this map |
| [_meta/invariants.md](_meta/invariants.md) | Non-negotiable CSP, Trusted Types, pure-core, determinism, and ID-parity rules |
| [_meta/schema.md](_meta/schema.md) | Closed card types (`object`, `process`) and verification status rules |
| [effects/CONTEXT.md](effects/CONTEXT.md) | Change-impact index ("If you are changing X, open these cards") + external consumers |
| [objects/CONTEXT.md](objects/CONTEXT.md) | Noun clusters: `core/` (4 cards) and `runtime/` (3 cards) |
| [processes/_index.md](processes/_index.md) | Generated index of the 3 live system workflows |
| `_templates/` | Blank starters (`object.md`, `process.md`) |
| `_tools/` | Standard-library Python validators (`links.py`, `index.py`) |

## Route by question

| Question | Go to |
|---|---|
| "What breaks if I change X?" | [effects/CONTEXT.md](effects/CONTEXT.md) |
| "What rules must every edit obey?" | [_meta/invariants.md](_meta/invariants.md) |
| "Where are IDs, diffs, slices, or label layouts owned?" | [objects/core/_index.md](objects/core/_index.md) |
| "Where are `<canopy-map>`, workers, ELK, or SVG export owned?" | [objects/runtime/_index.md](objects/runtime/_index.md) |
| "How does rendering, diff authoring, or CI verification run?" | [processes/_index.md](processes/_index.md) |
