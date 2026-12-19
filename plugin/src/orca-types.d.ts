/* Local ambient types so the plugin sources typecheck without generated .orca/types. */

interface TeXpaneDisposable {
  dispose(): void | Promise<void>;
}

interface TeXpaneFrameDocument {
  readonly value: string;
  readonly readOnly: boolean;
  change(value: string): void;
  flush?(): Promise<void>;
  onReplace(handler: (value: string) => void): TeXpaneDisposable;
  dispose(): void | Promise<void>;
}

interface TeXpaneDocumentContent {
  kind: 'text' | 'bytes';
  text?: string;
}

interface TeXpaneSessionOptions<T> {
  decode?: (content: TeXpaneDocumentContent) => T;
  encode?: (value: T) => TeXpaneDocumentContent;
  merge?: (base: T, outside: T, mine: T) => T;
}

interface TeXpaneFrameOrca {
  document?: {
    session<T = string>(options?: TeXpaneSessionOptions<T>): Promise<TeXpaneFrameDocument>;
    get?(): unknown;
    onDidChange?(handler: (doc: unknown) => void): TeXpaneDisposable;
    applyEdit?(edit: unknown): Promise<unknown>;
  };
  plugin: {
    request(name: string, input?: unknown, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<any>;
    on(event: string, handler: (payload: any) => void): TeXpaneDisposable;
  };
  host: {
    has?(method: string): boolean;
    call(method: string, ...args: any[]): Promise<any>;
  };
  on(event: string, handler: (payload: any) => void): TeXpaneDisposable;
  storage: {
    get(key: string): Promise<any>;
    set(key: string, value: any): Promise<void>;
    delete(key: string): Promise<void>;
    keys(): Promise<string[]>;
  };
  settings: {
    get(key?: string): Promise<any>;
    set(key: string, value: any): Promise<void>;
  };
  shell: {
    openExternal?(url: string): Promise<{ opened: boolean; reason?: string }>;
  };
  locale?: string;
}

declare var orca: TeXpaneFrameOrca;

declare module 'orca' {
  export interface Disposable {
    dispose(): void | Promise<void>;
  }

  export interface Atom<T> {
    readonly __atomValue?: T;
  }

  export interface OrcaNode {}

  export interface PanelContext {
    subscriptions: Disposable[];
    signal: AbortSignal;
    visible: ReadonlyAtom<boolean>;
    panel: { id: string };
  }

  export interface ReadonlyAtom<T> {
    readonly __atomValue?: T;
  }

  export type Gap = 'none' | 'xs' | 'sm' | 'md' | 'lg';
  export type Align = 'start' | 'center' | 'end' | 'stretch';
  export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
  export type Size = 'xs' | 'sm' | 'md';
  export type Variant = 'solid' | 'outline' | 'ghost';
  export type IconName = string;
  export type Press = () => unknown;

  export interface SelectOption {
    value: string;
    label: string;
    disabled?: boolean;
  }

  export interface KeyValueItem {
    key?: string;
    label: string;
    value?: string;
  }

  export interface PluginRequestOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
  }

  export interface PluginBridgeApi {
    request(name: string, input?: unknown, options?: PluginRequestOptions): Promise<any>;
    on(event: string, handler: (payload: any) => void): Disposable;
  }

  export interface HostApi {
    call(method: string, ...args: any[]): Promise<any>;
    has(method: string): boolean;
  }

  const plugin: PluginBridgeApi;
  const host: HostApi;
  const env: { locale: string; theme: string; client: string };
  function on(event: string, handler: (payload: any) => void): Disposable;
  function atom<T>(initial: T): Atom<T>;
  function atom<T>(key: string, initial: T, options?: { persist?: string; version?: number }): Atom<T>;
  function read<T>(atom: ReadonlyAtom<T>): T;
  function set<T>(atom: Atom<T>, value: T): void;
  function update<T>(atom: Atom<T>, updater: (previous: T) => T): void;

  export const Stack: any;
  export const Row: any;
  export const Box: any;
  export const Text: any;
  export const Heading: any;
  export const Button: any;
  export const IconButton: any;
  export const Badge: any;
  export const Card: any;
  export const List: any;
  export const ListItem: any;
  export const Input: any;
  export const Switch: any;
  export const Select: any;
  export const Separator: any;
  export const Progress: any;
  export const Spinner: any;
  export const EmptyState: any;
  export const Link: any;
  export const Code: any;
  export const Textarea: any;
  export const Checkbox: any;
  export const RadioGroup: any;
  export const Slider: any;
  export const Field: any;
  export const Tabs: any;
  export const Tab: any;
  export const Collapsible: any;
  export const Toolbar: any;
  export const Grid: any;
  export const Table: any;
  export const Tree: any;
  export const Markdown: any;
  export const CodeView: any;
  export const Image: any;
  export const KeyValue: any;
  export const Callout: any;
  export const Skeleton: any;
  export const RelativeTime: any;

  export interface PluginRequests {}
  export interface PluginPanelEvents {}
}

declare module 'orca/jsx-runtime' {
  export namespace JSX {
    interface Element {}
    interface IntrinsicElements {
      [name: string]: any;
    }
  }
  export function jsx(type: any, props: any, key?: any): JSX.Element;
  export function jsxs(type: any, props: any, key?: any): JSX.Element;
  export const Fragment: any;
}
