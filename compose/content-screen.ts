/**
 * The content screen for evaluation only (decision GU1): `scripts/screen-eval.ts` builds one here to
 * sweep a mode, a line or a window over a set. A turn's reads go through the market's stack, where
 * the gate builds the adapter (R2X). The tuning is the settings file's unless a sweep passes its
 * own, and the environment names only the host and its weights (AF6). Off unless `LOCAL_GUARD_URL`
 * is set or `enabled` is passed.
 */
import { qwen3GuardLocalDefinition } from "@adapters/content-screen/qwen3guard-local/definition";
import {
  createQwen3GuardPort,
  optionsOf,
} from "@adapters/content-screen/qwen3guard-local/port";
import { contentScreenConfig } from "@config/settings";
import { screenText } from "@core/content-screen/screen";
import type { ScreenOptions } from "@core/content-screen/screen";
import type {
  AdapterDepsWithPrompts,
  ContentScreenTuning,
  Ctl,
} from "@core/ports/common";
import type {
  ContentScreenPort,
  ScreenSource,
} from "@core/ports/content-screen";

export interface ContentScreenParts {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: typeof fetch;
  readonly now: () => number;
  /** On without `LOCAL_GUARD_URL`, at the default loopback address. */
  readonly enabled?: boolean | undefined;
  /**
   * The registry's words the guard reads with (registry batch 6, PRG190): an eval passes the
   * deployed seeds' view, read as evals read them. Required (PRG203), so a sweep built without it
   * does not compile where every read would be refused and scored as held.
   */
  readonly prompts: AdapterDepsWithPrompts["prompts"];
}

export function contentScreen(
  parts: ContentScreenParts,
  tuning: ContentScreenTuning = contentScreenConfig
) {
  const on = parts.enabled ?? Boolean(parts.env.LOCAL_GUARD_URL?.trim());
  if (!on) return undefined;
  const env = Object.fromEntries(
    qwen3GuardLocalDefinition.optionalEnv.flatMap((name) => {
      const value = parts.env[name];
      return value === undefined ? [] : [[name, value]];
    })
  );
  const port: ContentScreenPort = createQwen3GuardPort(
    parts.fetch,
    optionsOf(env, tuning, parts.prompts)
  );
  return {
    port,
    screen(
      text: string,
      source: ScreenSource,
      ctl: Ctl,
      options: Omit<ScreenOptions, "now"> = {}
    ) {
      return screenText(port, { text, source }, ctl, {
        ...options,
        now: parts.now,
      });
    },
  };
}
