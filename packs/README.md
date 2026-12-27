# Content packs

The engine in `src/` knows nothing about any story. Each game is one folder here: its maps, encounters, dialogue and quests.

- `practice-yard/`: a test fight with no story. Safe to share.
- `stonewatch/` (later): Steve's own game.
- Crack the Sun lives in `packs-private/`, which git ignores and `npm run content` refuses to let into the repository. It must never be published.

Every quest step in a story pack carries `hint_light`, `hint_full` and `journal_ref` for the optional hint button.
