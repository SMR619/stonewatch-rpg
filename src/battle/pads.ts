/** Keyboard and gamepad, turned into the same handful of commands. */
export type Command = 'up' | 'down' | 'left' | 'right' | 'ok' | 'back' | 'next' | 'prev' | 'use' | 'inspect' | 'end' | 'hint' | 'menu' | `slot${number}`;
export type Device = 'mouse' | 'touch' | 'keys' | 'pad';

const KEYS: Record<string, Command> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  w: 'up', s: 'down', a: 'left', d: 'right',
  Enter: 'ok', ' ': 'ok', Escape: 'back', Backspace: 'back', z: 'back',
  Tab: 'next', q: 'prev', r: 'next', f: 'use', i: 'inspect', e: 'end', h: 'hint', m: 'menu',
};
/** Standard layout: A 0, B 1, X 2, Y 3, LB 4, RB 5, LT 6, RT 7, View 8, Menu 9, d-pad 12 to 15. */
const PAD: Record<number, Command> = { 0: 'ok', 1: 'back', 2: 'use', 3: 'inspect', 4: 'prev', 5: 'next', 8: 'menu', 9: 'end', 7: 'hint', 12: 'up', 13: 'down', 14: 'left', 15: 'right' };

export class Pads {
  private down = new Map<string, number>();
  private frame = 0;
  private readonly abort = new AbortController();

  constructor(private readonly send: (c: Command, from: Device) => void) {
    addEventListener(
      'keydown',
      (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
        const c: Command | undefined = /^[0-9]$/.test(k) ? `slot${k === '0' ? 9 : Number(k) - 1}` : e.key === 'Tab' && e.shiftKey ? 'prev' : KEYS[k];
        if (!c) return;
        // A focused button already answers Enter and Space by itself.
        if (c === 'ok' && document.activeElement instanceof HTMLButtonElement) return;
        e.preventDefault();
        if (e.repeat && !['up', 'down', 'left', 'right'].includes(c)) return;
        this.send(c, 'keys');
      },
      { signal: this.abort.signal },
    );
    const poll = (now: number): void => {
      this.frame = requestAnimationFrame(poll);
      this.poll(now);
    };
    this.frame = requestAnimationFrame(poll);
  }

  private poll(now: number): void {
    let list: (Gamepad | null)[] = [];
    try {
      list = navigator.getGamepads?.() ?? [];
    } catch {
      return; // some frames refuse gamepads
    }
    const on = new Set<string>();
    for (const g of list) {
      if (!g) continue;
      g.buttons.forEach((b, i) => {
        const c = PAD[i];
        if (b.pressed && c) on.add(c);
      });
      const [x = 0, y = 0] = g.axes;
      if (x < -0.6) on.add('left');
      if (x > 0.6) on.add('right');
      if (y < -0.6) on.add('up');
      if (y > 0.6) on.add('down');
    }
    for (const c of on) {
      const next = this.down.get(c);
      const dir = ['up', 'down', 'left', 'right'].includes(c);
      if (next === undefined) {
        this.down.set(c, now + 320);
        this.send(c as Command, 'pad');
      } else if (dir && now > next) {
        this.down.set(c, now + 110);
        this.send(c as Command, 'pad');
      }
    }
    for (const c of [...this.down.keys()]) if (!on.has(c)) this.down.delete(c);
  }

  stop(): void {
    this.abort.abort();
    cancelAnimationFrame(this.frame);
  }
}
