/**
 * Placeholder tokens, drawn for this project (no outside art). 16 by 16 squares, one letter per pixel.
 * Letters are looked up in the sprite's own key first, then in the shared one.
 */
import { PAL } from './palette';

const { stone, earth, leaf, skin, blood, gold, water, magic, bone } = PAL;

type Key = Record<string, string>;
const SHARED: Key = {
  k: stone[0], K: earth[0], // outlines
  w: bone[4], W: bone[3], // whites
  m: stone[2], M: stone[3], N: stone[4], // metal
  y: gold[2], Y: gold[3],
  b: earth[1], B: earth[2], // leather, wood
  e: stone[0], // eyes
};

export interface Sprite {
  key: Key;
  rows: string[];
}

const human: Key = { s: skin[3], S: skin[2], t: skin[4] };
const goblin: Key = { g: leaf[3], G: leaf[2], h: leaf[4], k: leaf[0], r: blood[3] };

export const SPRITES: Record<string, Sprite> = {
  // Dwarf in heavy armor: tower shield, warhammer, red beard.
  hero_tactician: {
    key: { ...human, r: blood[2], R: blood[3], c: water[2], C: water[3], d: water[1] },
    rows: [
      '................',
      '................',
      '....kkkkkk......',
      '...kNNNNNNk..kkk',
      '..kNNYYYYNMk.kNk',
      '..kNssssssMkkNMk',
      '..kMseSSesMkkkk.',
      '.kkkRssssRkk.b..',
      'kCCCkRrrRRkk.b..',
      'kCYCkRRrRRMMkb..',
      'kYYYkMRRRMMssb..',
      'kCYCkMMRMMMkkb..',
      'kCYCkcccccck....',
      '.kCkkNkkNMk.....',
      '..k.kBk.kBk.....',
      '....kkk.kkk.....',
    ],
  },
  // Orc berserker: huge axe, bare arms, fur.
  hero_fury: {
    key: { s: leaf[4], S: leaf[2], t: leaf[3], r: blood[2], R: blood[3], f: earth[3], F: earth[2], h: blood[1] },
    rows: [
      '.....khhk....kk.',
      '....khRRhk..kNNk',
      '...khRRRRhkkNNNk',
      '...khssssskkNNMk',
      '...ksssssskkMMk.',
      '...kseSSeskkbk..',
      '...kssssssk.b...',
      '....kwssw k.b...'.replace(' ', 's'),
      '..kkfffffFkkb...',
      '.kssfFfFfFkssk..',
      '.kssrfFfFrkssk..',
      '.kSkrrrrrrk.b...',
      '..kkBBYYBBk.b...',
      '....kFkkFk..k...',
      '....kbk.kbk.....',
      '....kkk.kkk.....',
    ],
  },
  // Human priest: white and gold robe, holy staff.
  hero_conduit: {
    key: { ...human, h: earth[2], H: earth[3], c: bone[4], C: bone[3], d: bone[2] },
    rows: [
      '.............kk.',
      '....kkkkkk..kYYk',
      '...khHHHHhk.kYyk',
      '..khHHHHHHhk.kk.',
      '..khHssssHhk.b..',
      '..khsesseshk.b..',
      '..khssssssHk.b..',
      '..kHkssssk k.b..'.replace(' ', 'H'),
      '...kkcyyckkkkb..',
      '..kcccyyccccsb..',
      '..kcCcyycCcksb..',
      '..ksCcyycCk..b..',
      '...kCcyycCk..b..',
      '...kCcyycCk..b..',
      '...kdCyyCdk..k..',
      '....kkkkkk......',
    ],
  },
  // Wode elf in black: hood, two knives.
  hero_shadow: {
    key: { ...human, c: magic[1], C: magic[2], d: magic[0], k: '#0B0B12', v: magic[4] },
    rows: [
      '................',
      '.....kkkkkk.....',
      '....kcCCCCck....',
      '...kcCCCCCCck...',
      '...kCddddddCk...',
      '...kCdvddvdCk...',
      '...kCdssssdCk...',
      '....kCssssCk....',
      '..kkkcCCCCckkk..',
      '.kNkcCcccccCkNk.',
      '.kNkCcdyydcCkNk.',
      '.kNskccccccksNk.',
      '..kbkcCccCckbk..',
      '....kcckkcck....',
      '....kdk..kdk....',
      '....kkk..kkk....',
    ],
  },
  // Polder fire mage: big hat, flame in hand. Small.
  hero_elementalist: {
    key: { ...human, c: blood[2], C: blood[3], d: blood[1], o: gold[2], O: gold[3] },
    rows: [
      '................',
      '......kkk.......',
      '.....kCCck......',
      '....kCCcck......',
      '...kkCCCckk.....',
      '..kcCCyyCcck....',
      '.kkkkkkkkkkkk...',
      '...kssssssk..k..',
      '...ksesseskkkOk.',
      '...ksssssskkOOok',
      '....kkkkkkk.kook',
      '...kcCCCCckk.kk.',
      '..kscCyyCcssk...',
      '...kcCCCCckk....',
      '...kdcccc dk....'.replace(' ', 'c'),
      '....kkkkkk......',
    ],
  },
  // Devil censor: horns, gilded plate, mace.
  hero_censor: {
    key: { s: blood[3], S: blood[2], h: bone[2], H: bone[3], c: gold[2], C: gold[3], d: gold[1] },
    rows: [
      '..kk........kk..',
      '.kHk........kHk.',
      '.khhkkkkkkkkhhk.',
      '..khkSssssSkhk..',
      '...kkssssss kk..'.replace(' ', 'k'),
      '....kseSSesk.kkk',
      '....kssssssk.kNN',
      '.....kSssSk..kNM',
      '...kkNCCCCNkk.b.',
      '..kNNNCyyCNNNkb.',
      '..kMkNCyyCNkMsb.',
      '..kskMCCCCMk.kb.',
      '...k.kNyyNk...b.',
      '.....kNkkNk...k.',
      '.....kMk.kMk....',
      '.....kkk.kkk....',
    ],
  },
  // Goblins: small, big ears.
  foe_goblin_warrior: {
    key: { ...goblin, c: earth[2], C: earth[3] },
    rows: [
      '................',
      '................',
      '..............k.',
      '.............kNk',
      '.....kkkkkk..kNk',
      '.kk.kggggggk.kkk',
      'khhkggggggggkkb.',
      '.khgghgggghggkb.',
      '..kkgrgggrgkk.b.',
      '....kgggggGk..b.',
      '.....kwGwGk.kkb.',
      '...kkkcCCckkggb.',
      '..kggcCccCckk.b.',
      '...kkkcccck...b.',
      '.....kGkkGk...k.',
      '.....kk..kk.....',
    ],
  },
  foe_goblin_sniper: {
    key: { ...goblin, c: leaf[1], C: leaf[2] },
    rows: [
      '................',
      '................',
      '................',
      '.....kkkkkk..kk.',
      '....kCcccCCk.kBk',
      '.kkkCccccccCkkBk',
      'khhkCggggggCkNkB',
      '.khggrgggrggkN.B',
      '..kkggggggGkkNkB',
      '.....kGwwGk.kNbB',
      '...kkkcCCckkgNkB',
      '..kggcCccCcggNkB',
      '...kk.cccck.kkBk',
      '.....kGkkGk.kBk.',
      '.....kGkkGk..k..',
      '.....kk..kk.....',
    ],
  },
  foe_goblin_spinecleaver: {
    key: { ...goblin, c: stone[1], C: stone[2], a: blood[2] },
    rows: [
      '...........kkk..',
      '..........kNNNk.',
      '..........kNNNNk',
      '..........kkNNMk',
      '....kkkkkk.kbkk.',
      '.kkkaaaaaakkb...',
      'khhkggggggggb...',
      '.khggrgggrggb...',
      '..kkggGGgggkb...',
      '...kkwGGwgk.b...',
      '..kgkkkkkkkgkk..',
      '.kggcCCCCcggggk.',
      '.kggkcCCckkkbk..',
      '..kk.cccck..b...',
      '....kGGkGGk.k...',
      '....kkk.kkk.....',
    ],
  },
  foe_goblin_cursespitter: {
    key: { ...goblin, c: magic[1], C: magic[2], v: magic[3], V: magic[4] },
    rows: [
      '................',
      '............kkk.',
      '...........kVVvk',
      '....kkkkkk.kVvvk',
      '...kwCwwCwk.kkk.',
      '.kkkCCCCCCkk.b..',
      'khhkggggggggkb..',
      '.khggvgggvggkb..',
      '..kkgggggGkk.b..',
      '.....kwwwk...b..',
      '...kkkCCCkkkkb..',
      '..kggCcvcCkggb..',
      '...kkCcvcCkk.b..',
      '....kCcvcCk..b..',
      '....kCccccCk.k..',
      '.....kkkkkk.....',
    ],
  },
  foe_goblin_stinker: {
    key: { ...goblin, c: leaf[1], C: bone[1], p: leaf[4], P: bone[2] },
    rows: [
      '................',
      '................',
      '................',
      '....kkkkkk......',
      '...kggggggk.....',
      'kk.kgggggggkkk..',
      'khhggrgggrgghhk.',
      '.kkgggggggGkkk..',
      '...kCCCCCCk.....',
      '...kCPkkPCkkk...',
      '..kkkCCCCkgpPk..',
      '.kggkcccckkppkk.',
      '.kgkccccccgkppk.',
      '..kkccccccgk.kpk',
      '....kGkkGkk...k.',
      '....kkk.kk......',
    ],
  },
  foe_goblin_underboss: {
    key: { ...goblin, c: blood[2], C: blood[3], a: gold[2], A: gold[3] },
    rows: [
      '.....k..k..k....',
      '....kAkkAkkAk...',
      '....kAAAAAAAk.kk',
      '....kkkkkkkk.kNk',
      '.kkkggggggggkkNk',
      'khhkggggggggkkNk',
      '.khggrgggrggk.Nk',
      '..kkggggggGkkkNk',
      '....kwGGwGk.kaak',
      '..kkkkkkkkkkkgk.',
      '.kCCcaaaacCCgg..',
      '.kCccCCCCccCkk..',
      '.kckcCCCCckck...',
      '..k.kccccck.k...',
      '....kGGkGGk.....',
      '....kkk.kkk.....',
    ],
  },
};

/** Paints a sprite onto a 2D canvas. */
export function paintSprite(ctx: CanvasRenderingContext2D, id: string, ox = 0, oy = 0): void {
  const s = SPRITES[id];
  if (!s) return;
  s.rows.forEach((row, y) => {
    for (let x = 0; x < 16; x++) {
      const ch = row[x] ?? '.';
      if (ch === '.' || ch === ' ') continue;
      ctx.fillStyle = s.key[ch] ?? SHARED[ch] ?? '#ff00ff';
      ctx.fillRect(ox + x, oy + y, 1, 1);
    }
  });
}
