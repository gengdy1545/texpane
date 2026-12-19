import type { WordCategory, WordReport, WordStats } from '@texpane/core';
import type { HostMessages } from './localization.js';

export interface WordTally {
  en: number;
  zh: number;
  units: { label: string; count: number }[];
}

/** Default prose categories: body and abstract, matching the Orca panel defaults. */
export const DEFAULT_PROSE_CATEGORIES: readonly WordCategory[] = ['body', 'abstract'];

export function tallyStats(
  stats: WordStats | null | undefined,
  messages: HostMessages,
  categories: readonly WordCategory[] = DEFAULT_PROSE_CATEGORIES
): WordTally {
  const tally: WordTally = { en: 0, zh: 0, units: [] };
  if (!stats) return tally;
  for (const category of categories) {
    if (category === 'citations' || category === 'math') continue;
    const record = stats.words[category];
    if (!record) continue;
    tally.en += record.en;
    tally.zh += record.zh;
  }
  tally.units = [
    { label: messages.unitLabels.inlineMath, count: stats.inlineMath },
    { label: messages.unitLabels.displayMath, count: stats.displayMath },
    { label: messages.unitLabels.figures, count: stats.figures },
    { label: messages.unitLabels.tables, count: stats.tables }
  ];
  return tally;
}

export interface WordCountDetails {
  projectName: string;
  scopeLabel: string;
  header: string;
  summary: string;
  report: WordReport;
}

export function formatWordCountDetails(
  projectName: string,
  scopeLabel: string,
  report: WordReport,
  messages: HostMessages
): string {
  const tally = tallyStats(report.stats, messages);
  const lines: string[] = [];
  lines.push(messages.wordCountHeader(projectName, scopeLabel));
  lines.push(messages.wordCountSummary(tally.en, tally.zh));
  lines.push('');
  for (const category of DEFAULT_PROSE_CATEGORIES) {
    const record = report.stats.words[category];
    if (!record) continue;
    lines.push(`${messages.categoryLabels[category]}: ${messages.proseValue(record.en, record.zh)}`);
  }
  for (const unit of tally.units) {
    lines.push(`${unit.label}: ${messages.unitValue(unit.count)}`);
  }
  if (report.sections.length > 0) {
    lines.push('');
    lines.push(`${messages.unitLabels.sections} (${report.sections.length})`);
    for (const section of report.sections.slice(0, 180)) {
      const part = tallyStats(section.stats, messages);
      lines.push(
        `  ${section.file}:${section.line} ${section.title} — ${messages.wordCountSummary(part.en, part.zh)}`
      );
    }
  }
  if (report.notices.length > 0) {
    lines.push('');
    lines.push(messages.unitLabels.notices);
    for (const notice of report.notices) lines.push(`  ${messages.translateNotice(notice)}`);
  }
  lines.push('');
  lines.push(messages.countedSavedContent);
  return lines.join('\n');
}
