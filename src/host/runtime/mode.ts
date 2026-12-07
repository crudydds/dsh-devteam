import fs from 'node:fs';
import path from 'node:path';
import { dshHome } from '../../shared/config';
import { modeStateSchema, modeViewSchema } from '../../shared/schema';
import type { DshAgent, DshHostContext, DshProjectionHandle, DshSession } from '../../types/dsh';

const EVENT = 'team/mode';

export async function registerModeProjection(
  ctx: DshHostContext,
  { defaultOn = false }: { defaultOn?: boolean } = {},
): Promise<DshProjectionHandle<{ on?: boolean }> | undefined> {
  if (!ctx?.sessionProjections?.register) return undefined;
  return ctx.sessionProjections.register<{ on?: boolean }, { on: boolean }>({
    key: 'team-mode',
    stateVersion: 1,
    stateSchema: modeStateSchema(),
    init: () => ({}),
    apply: (state, event) => (event.type === EVENT ? { ...state, on: Boolean(event.data?.on) } : state),
    wire: {
      viewSchema: modeViewSchema(),
      view: (state) => ({ on: state.on === undefined ? defaultOn : Boolean(state.on) }),
    },
  });
}

export function ownSessionMode(handle?: DshProjectionHandle<{ on?: boolean }>, session?: DshSession): boolean | undefined {
  if (!handle || !session) return undefined;
  try {
    const val = handle.stateOf(session)?.on;
    return val === undefined ? undefined : Boolean(val);
  } catch {
    return undefined;
  }
}

export function fileOverrideMode(home?: string): boolean | undefined {
  try {
    const raw = fs.readFileSync(path.join(dshHome(home), 'team-mode'), 'utf8').trim().toLowerCase();
    return raw === 'on' ? true : raw === 'off' ? false : undefined;
  } catch {
    return undefined;
  }
}

export function setSessionMode(session: DshSession, on: boolean): boolean {
  session.append(EVENT, { on: Boolean(on) });
  return Boolean(on);
}

export function resolveTeamMode({
  agent,
  handle,
  defaultOn = false,
  findParent,
  home,
  env = process.env,
}: {
  agent?: DshAgent;
  handle?: DshProjectionHandle<{ on?: boolean }>;
  defaultOn?: boolean;
  findParent?: (agent: DshAgent) => DshAgent | undefined;
  home?: string;
  env?: NodeJS.ProcessEnv;
} = {}): boolean {
  const forced = String(env.TEAM_MODE || '').toLowerCase();
  if (forced === 'on' || forced === 'off') return forced === 'on';
  if (!handle) return defaultOn;

  for (let cur = agent, hops = 0; cur && hops < 8; hops++) {
    const own = ownSessionMode(handle, cur.session);
    if (own !== undefined) return own;
    cur = typeof findParent === 'function' ? findParent(cur) : undefined;
  }
  const file = fileOverrideMode(home);
  return file === undefined ? defaultOn : file;
}
