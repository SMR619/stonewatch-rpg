# Echoes of Stonewatch Keep

A free, single-player computer RPG in the style of the SSI Gold Box games, built from Steve's two-part tabletop campaign. Rule modes: Draw Steel and D&D 5.5 have playable combat; D&D 4e and Pathfinder 2e are planned. Plays in a browser and on the Steam Deck.

The engine is shared by two games. It holds no story: each game is a content pack (see `packs/README.md`), and private packs never enter this repository.

## Run it

```
npm ci
npm run dev        # http://localhost:5173, and the practice fight at http://localhost:5173/fight.html
npm run page       # packs the practice fight into one file: dist-page/index.html
```

## Checks (the same ones GitHub runs on every change)

```
npm run check      # type check, unit tests, content checks, build
npm run e2e        # opens the built game in a browser and checks for errors
```

## Layout

- `src/core/` pure game logic, no Phaser imports, testable without a browser
- `src/rules/` the rule modes behind one interface (`RulesModule` in `src/core/runner.ts`)
- `src/battle/` the fight screen: it reads plain Decisions and sends plain Answers, so it works for every mode
- `src/art/` the palette and placeholder sprites and tiles, drawn in code for this project
- `src/screens/` Phaser scenes and menus
- `content/` all game data: `shared/` is the same in every mode; `modes/<mode>/` holds each mode's numbers and text, so a mode can be removed without touching anything else
- `content/schemas/` the strict format for every kind of data file
- `packs/` story content, one folder per game, plus the story-free practice yard
- `tools/` content checks, rules data importers (`drawsteel/`, `dnd55/`) and build helpers
- `tests/unit/`, `tests/e2e/` automated tests
- `docs/` style bible, writing bible and the project record

## Art and text sizes

Art is drawn at 320x200 and shown at exactly 4x (1280x800 on the Steam Deck). Text is drawn at full size so it stays sharp. See `docs/style-bible.md`.

## How a fight works

A rules mode writes a fight as one generator. It yields a `Decision` (plain data: whose turn, what is possible, the odds) whenever somebody has to choose, and gets an `Answer` back. The screen, the monster tactics, the Hint button and the tests all answer the same decisions. A save is the seed plus the list of answers, and undo replays all but the last ones. To add a mode, implement `RulesModule` and `BattleSim`, then describe it to the screen with a `FightMode` in `src/battle/`.

See `docs/credits.md` for licenses.
