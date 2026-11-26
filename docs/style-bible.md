# Gold Box Game - Style Bible (draft for Steve's approval)

Draft 1, November 26, 2026. This page fixes how the game looks, so every image matches no matter which tool made it. Nothing here is final until you approve it.

## The look in one line

The Gold Box screen layout (first-person view, party roster, text log, overhead combat grid) drawn in 16-bit pixel art in the spirit of A Link to the Past: rich but limited colors, clean dark outlines, light from the top left. All art is our own. Nothing is copied from Nintendo's or SSI's games.

## Screen size

- All art is drawn on a 320 x 200 pixel canvas, the size the original Gold Box games used.
- It is shown at exactly 4 times that size on the Steam Deck, which fills its 1280 x 800 screen with no blur and no black bars.
- On other screens the game uses the largest whole-number size that fits (5x on a 1920 x 1080 monitor) and fills the rest with a dark border. Pixels are never stretched by odd amounts, so they never look uneven.
- Text and menus are drawn at the full screen size, not at 320 x 200, so letters stay sharp.

## Exploring screen layout (in art pixels)

- First-person view: 176 x 120, top left, with an 8-pixel frame.
- Party roster: 120 wide, top right: name, hit points and condition for each of the 6 characters.
- Text log: full width, 56 tall, along the bottom.
- The frame is carved stone with gold trim, from the Stone and Gold color ramps below.

## Colors

One fixed palette of 48 colors for the whole game. Every image is forced onto it by script, which is what makes art from different tools match.

| Ramp | Darkest to lightest |
|---|---|
| Stone (walls, the keep) | #1B1E22 #353B46 #535A6E #797E9A #B0B0C0 |
| Earth (dirt, wood, leather) | #281A15 #4F3222 #795434 #AB8149 #C1AD86 |
| Foliage (forest, grass) | #172211 #25411B #336529 #44983E #70B872 |
| Skin | #47251F #82422B #BF6E40 #D4A57D #E0CFB8 |
| Blood and banner red | #35121C #631725 #95232C #CF3330 #D3877D |
| Gold and torchlight | #523314 #986416 #DFA620 #E8CD5E #EBE4AD |
| Water and sky | #12262B #1C4254 #2E638A #4783C2 #94ABD1 |
| Magic and undead violet | #1C1528 #37234D #62397F #9656B3 #C09BCA |
| Bone and parchment | #5F4E3A #988052 #BBAD81 #D4CFAF #E8E7D9 |
| Screen colors | #0B0B12 (background) #F4F0E6 (text) #E8D48B (highlight) |

- Darker shades lean cooler and lighter shades lean warmer, the way 16-bit artists shaded.
- One sprite or token uses at most 15 colors plus see-through, the same limit the Super Nintendo had.
- Mood follows your adventure's tone (dark, desperate, isolated): muted stone and forest most of the time, with warm torchlight and Velmora's red banner as the bright spots.
- Proposed: Part 2, under the tyrant, uses the same palette with fewer bright colors in towns, so the world looks harsher until the party frees it.

## Shapes and shading

- Light always comes from the top left.
- Characters, monsters and items get a 1-pixel outline in the darkest shade of their own color, not pure black.
- Floor and wall tiles have no outline.
- Three or four shades per material. No smooth gradients, no blur, no soft edges against the background. A little checkerboard dithering is allowed on large areas like skies.
- No single stray pixels ("orphan pixels") and no half-pixel lines; the cleanup scripts check this.

## Sizes

| Thing | Size in art pixels |
|---|---|
| Map and combat tiles | 16 x 16 |
| Combat token, small or medium creature | 16 x 16 |
| Combat token, large creature | 32 x 32 (huge 48 x 48) |
| Party walking sprite (towns, overland) | 16 x 24 |
| Character portrait in the roster or creation | 48 x 56 |
| Portrait in conversations | 64 x 80 |
| Item and power icons | 16 x 16 |
| First-person walls | one set per dungeon style, drawn at 4 depths |
| Cutscene stills | 320 x 200 |

## Animation

- Two to four frames, 8 to 12 frames a second.
- Combat tokens: 2-frame idle, short attack and hit flashes.
- Spells and effects use the Magic, Gold or Blood ramps.

## Text

- Sharp pixel-style font drawn at full screen size. The exact font gets picked and its license checked in Phase 1.
- Body text 20 pixels tall on the Deck screen; small labels 16; nothing ever under 12.
- Light text on the dark background (#F4F0E6 on #0B0B12). Keywords may use the highlight color, a few words at a time.

## Easy to read for everyone

- Never show something only by color (red for hurt, green for healthy). Add an icon or a word too.
- Every button prompt shows the icon of the device being used (Deck buttons, controller or keyboard).

## Where art comes from

- Portraits, cutscenes and concept art: ChatGPT in your Chrome (your decision).
- Sprites, tiles and tokens: Retro Diffusion (budget approved Nov 26).
- Every image then goes through the cleanup scripts: snapped to the pixel grid, forced onto the palette, cut to the exact size, outlined, and checked.

## Approval test

You approve this page, then three sample images in this style (roadmap step 4.2) before any art is made in bulk.
