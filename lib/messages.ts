import type { BoxInfo } from './overlay';

export interface ScoreItem {
  hash: string;
  text: string;
}

/** content script -> background */
export interface ScoreRequest {
  type: 'score';
  items: ScoreItem[];
}

export interface ScoreResponse {
  scores: Record<string, number>;
}

/** background -> offscreen document */
export interface OffscreenScoreRequest {
  target: 'offscreen';
  type: 'score';
  texts: string[];
}

export interface OffscreenScoreResponse {
  scores: number[];
}

/** offscreen document -> background */
export interface OffscreenIdleNotice {
  type: 'offscreen-idle';
}

/** popup or test -> content script */
export interface StatsRequest {
  type: 'stats';
  /** Also return the start of each tracked block with its score. Used by tests. */
  detail?: boolean;
  /** Zero the perf counters after reading them (the benchmark measures a window). */
  resetPerf?: boolean;
}

export interface BlockDetail {
  text: string;
  words: number;
  score?: number;
}

export interface Stats {
  host: string;
  href: string;
  active: boolean;
  marked: number;
  blocks: number;
  scored: number;
  pending: number;
  /** Number of batched render passes so far. Tests use it to check there is no polling. */
  renders: number;
  details?: BlockDetail[];
  /** Render and text-map cost so far (ms). The perf benchmark and the tests read it. */
  perf: {
    renderMsTotal: number;
    renderMsMax: number;
    mapMsTotal: number;
    mapMsMax: number;
    map: { state: string; items: number; dynamicItems: number; tooLarge: boolean; walks: number; measures: number; buildMsTotal: number; observedRoots: number };
  };
  /** The marked blocks (at most 50) with their score and whether the label is drawn. The side panel lists them. */
  list: { text: string; score: number; label: 'shown' | 'hidden' | 'pending' | 'toolarge' | 'offscreen' }[];
  /** Boxes drawn on the page. Only with `detail`. Used by tests. */
  marks?: BoxInfo[];
}

/** test hook -> content script */
export interface TestHookRequest {
  type: 'test-hook';
  shadowApiMissing?: boolean;
}

/** test hook -> background */
export interface ClearCacheRequest {
  type: 'clear-cache';
}
