import { dailyNoticesJob } from "./daily-notices.js";
import type { JobDefinition } from "./job.js";

/** Every kind of job the server runs. A job of a kind missing here waits forever. */
export const JOB_DEFINITIONS: readonly JobDefinition[] = [dailyNoticesJob];
