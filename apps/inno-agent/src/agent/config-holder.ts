import type { InnoConfig } from "../config.js";

/** Mutable holder passed to agent extensions/tools so live config updates are visible. */
export interface ConfigHolder {
	current: InnoConfig;
}
