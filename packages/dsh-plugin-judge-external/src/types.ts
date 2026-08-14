// Judge daemon JSONL wire types. Ported from
// apps/bridge/src/judge/gateway.ts — the Python daemon's protocol is
// unchanged, we just move consumption from the bridge into a plugin.

export interface JudgeEvaluationRequest {
  schema_version?: string;
  request_id?: string;
  mode?: 'joint' | 'modular';
  input: {
    run_id: string;
    step_id: string;
    agent_id?: string | null;
    parent_step_id?: string | null;
    attempt_index?: number;
    task_goal: string;
    plan_step: string;
    expected_state: Array<{ criterion_id: string; description: string }>;
    previous_state: Record<string, unknown> | string;
    action: Record<string, unknown>;
    observation: Record<string, unknown>;
    constraints?: string[];
    context?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    progress_threshold?: number;
    /**
     * Number of majority-vote samples the daemon should take before
     * verdict. Per-persona value comes from the persona registry's
     * `judgeMode.repeats` (default 1). Old gateway hard-coded 3.
     */
    repeats?: number;
    /**
     * Verdict confidence gate in [0, 1]. Per-persona value from
     * `judgeMode.threshold` (default 0.5).
     */
    confidence_threshold?: number;
  };
  metadata?: Record<string, unknown>;
}

export interface JudgeEvaluationSuccess {
  status: 'succeeded';
  result: {
    evaluation_id: string;
    verdict: string;
    next_action: string;
    confidence: number;
    progress_score: number;
    alignment_level: number;
    reason_code: string;
    evidence: string[];
    directive: {
      action: string;
      advance_plan: boolean;
      requires_human_review: boolean;
      target_step_id: string | null;
      instruction: string;
    };
  };
}

export interface JudgeEvaluationFailure {
  status: 'failed';
  error: {
    code: string;
    message: string;
    retryable: boolean;
  };
}

export type JudgeEvaluationResponse =
  | JudgeEvaluationSuccess
  | JudgeEvaluationFailure;

/** Public service surface — what the executor plugin depends on. */
export interface JudgeService {
  /**
   * Send one evaluation request to the Python daemon. Never rejects:
   * daemon crashes / timeouts / write failures all settle as a
   * `failed` response so the executor can decide (retry vs human-review).
   */
  evaluate(request: JudgeEvaluationRequest): Promise<JudgeEvaluationResponse>;
  /** True once the daemon has posted its `ready` frame. */
  isReady(): boolean;
  /** Startup metadata (model, base URL) reported by the daemon on ready. */
  getStartupInfo(): { model?: string; baseUrl?: string };
}
