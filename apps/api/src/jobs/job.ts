import type { Db } from "../db/client.js";

/** What a handler gets: ids only. It reads what it needs when it runs (ADR-0022). */
export interface JobRun {
  /** The restricted connection: a job reads and writes inside its own company only. */
  db: Db;
  /** Also the idempotency key for an outside service: a job can run twice. */
  jobId: string;
  workspaceId: string;
  subjectId: string;
  /** For a daily job, the company's local day as YYYY-MM-DD. */
  onceKey: string | null;
  /** 1 on the first try. */
  attempt: number;
  /**
   * Aborted when the step ran too long or another runner has the job. Nobody
   * waits for the step any more; pass it to outside calls so they end too.
   */
  signal: AbortSignal;
}

export type StepResult =
  /** One step is saved and there is more to do. Starts the count of tries again. */
  | { state: "progress" }
  /** Done, or nothing left to do. */
  | { state: "finished" }
  /** Not now. Does not count as a try. */
  | { state: "again"; at: Date }
  /** Trying again cannot help. The code stays visible on the job. */
  | { state: "stopped"; code: string };

export interface JobDefinition {
  kind: string;
  /** Add one job per company and local day. Its subject is the company itself. */
  daily?: true;
  /**
   * One small step. A throw is a failed try, and so is a step longer than
   * STEP_LIMIT_MS. The step runs again later, perhaps while a step that ran too
   * long is still going, so it must be safe to run twice, also at the same time.
   */
  step(run: JobRun): Promise<StepResult>;
}

/** A failed try with a stable code. Any other throw is a server bug and is reported as one. */
export class JobTryFailed extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "JobTryFailed";
  }
}
