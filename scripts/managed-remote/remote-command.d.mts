export const DEFAULT_STARTUP_TIMEOUT_SECONDS: number;
export const MAX_STARTUP_TIMEOUT_SECONDS: number;
export const MAX_PAYLOAD_BYTES: number;
export const REMOTE_LAUNCHER_PROGRAM: string;

export class ManagedRemoteError extends Error {
  readonly code: string;
  constructor(code: string, message: string);
}

export function sha256Hex(data: string | Uint8Array): string;
export function shellQuote(value: string): string;

export function encodeLaunchHeader(options: { sha256: string; length: number }): Buffer;
export function encodeLaunchInput(
  payload: Buffer | Uint8Array,
  options?: { sha256?: string; length?: number }
): Buffer;

export interface BuildRemoteCommandOptions {
  launcherSource: string;
  project: string;
  payloadSha256: string;
  payloadLength: number;
  nodePath?: string;
  startupTimeoutSeconds?: number;
}

export function buildRemoteCommand(options: BuildRemoteCommandOptions): string;

export interface ManagedRemoteLaunch {
  readonly command: string;
  readonly stdin: Buffer;
}

export interface CreateManagedRemoteLaunchPlanOptions {
  launcherSource: string;
  serverJs: Buffer | Uint8Array;
  expectedSha256: string;
  project: string;
  nodePath?: string;
  startupTimeoutSeconds?: number;
}

export function createManagedRemoteLaunchPlan(options: CreateManagedRemoteLaunchPlanOptions): ManagedRemoteLaunch;
