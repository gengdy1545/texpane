/** Serializable statistics used by the local counter, worker and Orca panel. */
export const wordCategories = [
  'body',
  'abstract',
  'title',
  'headings',
  'captions',
  'tables',
  'footnotes',
  'appendix',
  'citations',
  'references',
  'math'
] as const;
export type WordCategory = (typeof wordCategories)[number];
export interface WordTally {
  en: number;
  zh: number;
}
export interface WordStats {
  words: Record<WordCategory, WordTally>;
  inlineMath: number;
  displayMath: number;
  figures: number;
  tables: number;
}
export type WordScope = 'project' | 'file' | 'selection';
export interface WordReport {
  stats: WordStats;
  sections: { file: string; line: number; title: string; stats: WordStats }[];
  notices: string[];
  /** Project report depends on the bibliography produced by the current build. */
  usesBibliography?: boolean;
}
export function emptyStats(): WordStats {
  return {
    words: Object.fromEntries(wordCategories.map(k => [k, { en: 0, zh: 0 }])) as WordStats['words'],
    inlineMath: 0,
    displayMath: 0,
    figures: 0,
    tables: 0
  };
}
export function addStats(target: WordStats, part: WordStats): void {
  for (const key of wordCategories) {
    target.words[key].en += part.words[key].en;
    target.words[key].zh += part.words[key].zh;
  }
  target.inlineMath += part.inlineMath;
  target.displayMath += part.displayMath;
  target.figures += part.figures;
  target.tables += part.tables;
}

/** Document-order stream. A heading starts a new section before its word counts. */
export type CountEvent =
  | { kind: 'include'; path: string }
  | { kind: 'heading'; title: string; line: number }
  | { kind: 'appendix' }
  | { kind: 'bibliography' }
  | { kind: 'stats'; stats: WordStats }
  | { kind: 'notice'; message: string };
