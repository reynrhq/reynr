import { saveJson } from "./storage";

export type SplitSide = "right" | "down";

const RATIO_KEY = "reynr.splitRatio.v1";
const LIMIT = 0.2;

/** Share of the first pane. Neither pane can get too small to use. */
export function clampRatio(value: number): number {
  return Number.isFinite(value) ? Math.min(1 - LIMIT, Math.max(LIMIT, value)) : 0.5;
}

const load = (key: string) => (): number => {
  try {
    return clampRatio(JSON.parse(localStorage.getItem(key) ?? "0.5"));
  } catch {
    return 0.5;
  }
};
export const loadRatio = load(RATIO_KEY);

export const saveRatio = (ratio: number) => saveJson(RATIO_KEY, ratio);
/** The same for the upper of two rows. */
const ROWS_KEY = "reynr.splitRows.v1";
export const loadRowRatio = load(ROWS_KEY);
export const saveRowRatio = (ratio: number) => saveJson(ROWS_KEY, ratio);
