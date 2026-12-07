// Minimal, verified TypeScript declarations for DeepSeek Harness (DSH 0.2.2+) Cordis host/client APIs.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type React from 'react';

export interface DshSchema<T> {
  parse(value: unknown): T;
}

export interface DshSessionEvent {
  type: string;
  seq?: number;
  time?: number;
  data?: Record<string, unknown>;
}

export interface DshSessionHeader {
  cwd?: string;
  parentSession?: string;
}

export interface DshSession {
  id: string;
  header?: DshSessionHeader;
  append(type: string, data: Record<string, unknown>): void;
}

export interface DshModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface DshAgent {
  id: string;
  session?: DshSession;
  options?: { provider?: string; model?: string };
  model?: {
    current(): DshModelSelection | undefined;
    select(sel: DshModelSelection): void;
  };
  steer?(msg: unknown): void;
  followup?(msg: unknown): void;
  whenIdle?(): Promise<void>;
}

export interface DshProjectionHandle<TState> {
  stateOf(session: DshSession): TState;
}

export interface DshHostContext {
  workingDirectory?: { get(session?: DshSession): string | undefined };
  sessionProjections?: {
    register<TState, TView>(def: {
      key: string;
      stateVersion: number;
      stateSchema: DshSchema<TState>;
      init(): TState;
      apply(state: TState, event: DshSessionEvent): TState;
      wire: {
        viewSchema: DshSchema<TView>;
        view(state: TState): TView;
      };
    }): Promise<DshProjectionHandle<TState>> | DshProjectionHandle<TState>;
  };
  systemPrompt?: {
    section(def: {
      name: string;
      order: number;
      interpolate?: boolean;
      text(context: { agent?: DshAgent }): string;
    }): void;
  };
  agents?: { list(): DshAgent[] };
  webServer?: {
    register(def: {
      kind: 'prefix';
      path: string;
      handler(req: IncomingMessage, res: ServerResponse): void | Promise<void>;
    }): () => void;
  };
  connection?: {
    requestRejection?(req: IncomingMessage): { code?: string; message?: string } | null | undefined;
  };
  get?(name: string): { list?(): DshAgent[] } | undefined;
  effect?(fn: () => void | (() => void), label?: string): void;
  inject?(deps: string[], fn: (c: {
    effect(fn: () => void | (() => void)): void;
    commands: {
      register(def: {
        name: string;
        description: string;
        handler(arg: { agent?: DshAgent; rawInput: string }): Promise<{ kind: 'success' | 'error'; text: string }>;
      }): () => void;
    };
  }) => void): void;
  on(event: string, listener: (...args: any[]) => any, prepend?: boolean): void;
}

export interface DshClientContext {
  slots: {
    inject(slotName: string, fn: () => void): void;
    register(meta: Record<string, unknown>, component: React.ComponentType<any>): void;
  };
  sessions?: {
    binding(sessionId: string): {
      session?: {
        command(cmd: string): Promise<{ ok: boolean; error?: { code?: string; message?: string }; value?: { matched?: boolean } }>;
      };
    } | undefined;
  };
}
