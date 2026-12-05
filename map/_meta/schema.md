# System Map Schema

Closed set of card types for [../AGENTS.md](../AGENTS.md). Every card carries YAML frontmatter and relative markdown links.

## Card types

| `type` | Lives in | Purpose | Required sections |
|---|---|---|---|
| `object` | `objects/<cluster>/` | Durable module, data contract, or UI surface (noun) | One sentence, Why this shape, Shape (with `path:line`), Connected to (`owns` / `owned-by` / `joins` / `looks-like-but-is-not`), If you change this (`Hits` / `Does not hit`), Surfaces, See |
| `process` | `processes/` | Real runtime or build/verify workflow (verb) | One sentence, Input → Movement → Output, Why this shape, Steps (with `path:line`), If you change this (`Hits` / `Does not hit`), Surfaces, See |

## Frontmatter fields

- `type`: `object` or `process`
- `cluster`: `core` or `runtime` (objects only)
- `universe`: `live` | `leftover` | `ghost`
- `status`: `stub` | `verified` | `stale`
- `verified_at`: `YYYY-MM-DD` (required when `status: verified`)
- `commit`: short git SHA verified against (required when `status: verified`)
- `entity`: repo-relative owning source path (objects)
- `consumes` / `produces`: list of relative `.md` paths to object cards (processes)
- `description`: one concise line rendered into generated `_index.md` files

## Rules

- Source code wins if a card and code ever disagree; update the card or mark it `status: stale`.
- `Hits` / `Does not hit` are first-order only. `Does not hit` names the plausible neighboring module that is the *wrong* place to edit.
- Regenerate `_index.md` via `python3 -I map/_tools/index.py` — never edit generated indexes by hand.
