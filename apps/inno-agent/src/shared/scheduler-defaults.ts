/**
 * Default timezone for scheduled jobs when neither the job nor the global
 * `scheduler.timezone` config specifies one. Lives in `shared/` so `config.ts`
 * does not depend on `scheduler/`.
 */
export const DEFAULT_SCHEDULER_TIMEZONE = "Asia/Shanghai";
