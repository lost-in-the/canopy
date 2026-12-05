# System Map — How to Walk and Maintain

This map follows ICM Architect's **System map** form: small catalog files route to verified noun and verb cards so any agent can answer "what is this" and "what else moves" in two hops under ~8,000 tokens.

## Walking protocol

1. Start at [../AGENTS.md](../AGENTS.md) or [AGENTS.md](AGENTS.md).
2. Before editing any module, open [effects/CONTEXT.md](effects/CONTEXT.md) and read only the cards it names plus [_meta/invariants.md](_meta/invariants.md).
3. Follow a card's `See` link straight into `src/` before writing code. Never read every card in `objects/` at once.

## Updating the map

- Copy new cards from `_templates/object.md` or `_templates/process.md` per [_meta/schema.md](_meta/schema.md).
- Mark `status: verified` only with a `verified_at` date, `commit` SHA, and checked `path:line` citations. If source moves without a re-check, set `status: stale`.
- Regenerate indexes after adding or renaming any card (never edit `_index.md` by hand):
  `python3 -I map/_tools/index.py map/objects/core map/objects/runtime map/processes`
- Verify every relative markdown link and contract input path resolves:
  `python3 -I map/_tools/links.py .`
