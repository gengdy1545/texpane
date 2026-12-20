/** Panel-side helpers for the managed SSH flow. Kept free of Orca imports for focused tests. */

import type { ManagedChoice, ManagedConnectionCode, ManagedDiscoveryResult } from './protocol.js';

export const MANAGED_DISCOVER_TIMEOUT_MS = 60_000;
export const MANAGED_CONNECT_TIMEOUT_MS = 120_000;

export interface ManagedCandidate {
  candidateToken: string;
  environment: string;
}

export type ManagedBusy = 'discover' | 'inspect' | 'connect';

const MANAGED_CODE_LIST: readonly ManagedConnectionCode[] = [
  'managed_unavailable',
  'managed_no_match',
  'managed_target_changed',
  'managed_invalid_alias',
  'managed_node_required',
  'managed_node_incompatible',
  'managed_node_runtime_invalid',
  'managed_start_failed',
  'managed_tunnel_failed',
  'managed_timeout',
  'cancelled'
];

const MANAGED_CODE_SET = new Set<string>(MANAGED_CODE_LIST);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function asManagedConnectionCode(value: unknown): ManagedConnectionCode | null {
  return typeof value === 'string' && MANAGED_CODE_SET.has(value) ? (value as ManagedConnectionCode) : null;
}

/** Validates a managedDiscover answer before the panel renders any field from it. */
export function parseManagedDiscoveryResult(value: unknown): ManagedDiscoveryResult | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'choose') {
    if (!Array.isArray(value.choices)) return null;
    const choices: ManagedChoice[] = [];
    for (const entry of value.choices) {
      if (!isRecord(entry)) return null;
      if (!isNonEmptyString(entry.choiceToken) || !isNonEmptyString(entry.label)) return null;
      choices.push({ choiceToken: entry.choiceToken, label: entry.label });
    }
    if (choices.length === 0) return null;
    const selected = value.selectedChoiceToken;
    if (typeof selected === 'string' && choices.some(choice => choice.choiceToken === selected)) {
      return { kind: 'choose', choices, selectedChoiceToken: selected };
    }
    // An absent, malformed or foreign selection is dropped: the picker stays unselected.
    return { kind: 'choose', choices };
  }
  if (value.kind === 'confirm') {
    if (!isNonEmptyString(value.candidateToken)) return null;
    if (!isNonEmptyString(value.environment)) return null;
    return { kind: 'confirm', candidateToken: value.candidateToken, environment: value.environment };
  }
  if (value.kind === 'error') {
    const code = asManagedConnectionCode(value.code);
    return code ? { kind: 'error', code } : null;
  }
  return null;
}

export function managedCodeFromRequestError(
  error: unknown,
  fallback: ManagedConnectionCode
): ManagedConnectionCode {
  let code: unknown = null;
  if (isRecord(error)) code = error.code;
  if (typeof code !== 'string') return fallback;
  if (code === 'timeout') return 'managed_timeout';
  if (code === 'cancelled' || code === 'aborted') return 'cancelled';
  if (code === 'target_changed') return 'managed_target_changed';
  if (code === 'invalid_alias') return 'managed_invalid_alias';
  if (code === 'unavailable') return 'managed_unavailable';
  return asManagedConnectionCode(code) ?? fallback;
}
