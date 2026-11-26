# Echoes of Stonewatch Keep

A free, single-player computer RPG in the style of the SSI Gold Box games, built from Steve's two-part tabletop campaign. Three rule modes share one story: D&D 4e, Pathfinder 2e and Draw Steel. Plays in a browser and on the Steam Deck.

## Run it

```
npm ci
npm run dev        # opens a local server at http://localhost:5173
```

## Checks (the same ones GitHub runs on every change)

```
npm run check      # type check, unit tests, content checks, build
npm run e2e        # opens the built game in a browser and checks for errors
```

## Layout

- `src/core/` pure game logic, no Phaser imports, testable without a browser
- `src/rules/` the rule modes (4e, PF2e, Draw Steel) behind one interface
- `src/screens/` Phaser scenes and menus
- `content/` all game data: `shared/` is the same in every mode; `modes/<mode>/` holds each mode's numbers and text, so a mode can be removed without touching anything else
- `content/schemas/` the strict format for every kind of data file
- `tools/` content checks and build helpers
- `tests/unit/`, `tests/e2e/` automated tests
- `docs/` style bible, writing bible and the project record

## Art and text sizes

Art is drawn at 320x200 and shown at exactly 4x (1280x800 on the Steam Deck). Text is drawn at full size so it stays sharp. See `docs/style-bible.md`.
