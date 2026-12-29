import { createContext, useContext } from "react";
import type { AppConfig, Walker } from "./data/queries";
import type { DateStr } from "./lib/tz";

export interface AppContext {
  walker: Walker;
  walkers: Walker[];
  selectWalker: (id: string) => void;
  refreshWalkers: () => void;
  appConfig: AppConfig;
  /** "Enough data" in walking seconds (app_config.enough_data_minutes x 60). */
  enoughSeconds: number;
  /** The walker's local date right now. Never the browser's. */
  today: DateStr;
  nowMs: number;
  /** walkers.weight_display_factor. 1.0 unless the owner supplies a value. */
  factor: number;
  /** True when the factor is not 1.0: every weight is then labeled "estimated". */
  estimated: boolean;
  email: string;
  online: boolean;
  signOut: () => void;
}

export const Ctx = createContext<AppContext | null>(null);

export function useApp(): AppContext {
  const c = useContext(Ctx);
  if (!c) throw new Error("useApp outside the app shell");
  return c;
}
