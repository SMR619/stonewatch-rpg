/** Small saved things in this browser. Private windows can refuse storage, so nothing here may throw. */
import type { SavedBattle } from '../core/runner';

const PREFIX = 'stonewatch-engine:';

export function load<T>(name: string): T | null {
  try {
    const s = localStorage.getItem(PREFIX + name);
    return s ? (JSON.parse(s) as T) : null;
  } catch {
    return null;
  }
}
export function store(name: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(PREFIX + name);
    else localStorage.setItem(PREFIX + name, JSON.stringify(value));
  } catch {
    /* no storage: the fight just can't be resumed later */
  }
}

export interface FightSave {
  party: string[];
  difficulty: string;
  revision: number;
  round: number;
  battle: SavedBattle;
}

export interface Settings {
  pace: 'slow' | 'normal' | 'fast';
  askAll: boolean;
}
export const PACES: Record<Settings['pace'], number> = { slow: 0.6, normal: 1, fast: 2.6 };
export const settings = (): Settings => ({ pace: 'normal', askAll: false, ...load<Partial<Settings>>('settings') });
