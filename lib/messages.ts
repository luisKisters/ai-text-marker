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
  details?: BlockDetail[];
}

/** test hook -> background */
export interface ClearCacheRequest {
  type: 'clear-cache';
}
