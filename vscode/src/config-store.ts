import { sanitizeStoredConfig, type ProjectConfig, type ProjectConfigStore } from '@texpane/core';

/** The subset of VS Code's Memento used by the host config store. */
export interface ConfigMemento {
  get<T>(key: string, defaultValue?: T): T | undefined;
  update(key: string, value: unknown): Thenable<void> | Promise<void> | void;
}

/**
 * Storage key scoped to both the workspace host and the canonical project root so a
 * local project and a Remote SSH project with the same path never share consent or settings.
 */
export function configStorageKey(hostKey: string, rootReal: string): string {
  return `texpane.projectConfig.v1:${JSON.stringify([hostKey, rootReal])}`;
}

/**
 * Project configuration and compilation consent stored in extension-host storage (outside the
 * project tree). This is the single source of truth handed to ProjectSession.
 */
export class HostProjectConfigStore implements ProjectConfigStore {
  constructor(
    private readonly memento: ConfigMemento,
    private readonly hostKey: string
  ) {}

  async load(rootReal: string): Promise<Partial<ProjectConfig> | null> {
    const raw = this.memento.get<unknown>(configStorageKey(this.hostKey, rootReal));
    if (raw == null) return null;
    return sanitizeStoredConfig(raw);
  }

  async save(rootReal: string, config: ProjectConfig): Promise<void> {
    const snapshot: ProjectConfig = {
      main: config.main,
      engine: config.engine,
      compileMode: config.compileMode,
      trusted: config.trusted
    };
    await this.memento.update(configStorageKey(this.hostKey, rootReal), snapshot);
  }
}
