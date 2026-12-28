# Content data

Every file here is checked by `npm run content` against `schemas/`. A file that breaks its format fails the checks with a message naming the file and the field.

| Folder | What | Format |
|---|---|---|
| `shared/creatures/` | what a creature is, the same in every mode | `creature.schema.json` |
| `shared/items/` | what an item is, the same in every mode | `item.schema.json` |
| `modes/4e/monsters/` | 4e stat blocks (link to a shared creature) | `mode-4e-monster.schema.json` |
| `modes/4e/powers/` | 4e powers | `mode-4e-power.schema.json` |
| `modes/4e/items/` | 4e item rules (link to a shared item) | `mode-4e-item.schema.json` |
| `modes/pf2e/`, `modes/drawsteel/` | added in Phase 2 | to come |
| `maps/` | Tiled maps saved as `.tmj` (16x16 tiles; layers `floor`, `walls`, `markers`; properties `id`, `chapter`) | `map.schema.json` |
| `dialogue/` | ink scripts; voiced lines end with `#line:<id> #speaker:<id>` | must compile |
| `voice/lines.json` | one entry per voiced line, text and hash must match the ink | `voice-lines.schema.json` |

Rules:
- ids are snake_case, match the file name, and are never reused.
- `status` is `placeholder`, `draft` or `final`. Files whose ids start with `test_` are stand-ins for the checks.
- The 4e formats are drafts until they are checked against the books in Phase 1.
- Player choices are never voiced.
