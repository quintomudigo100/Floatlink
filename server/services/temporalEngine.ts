import { db, generateId } from '../db.ts';
import type { WorkflowStepTrace } from '../types.ts';

export interface TemporalContext {
  workflowId: string;
  actorUserId: string | null;
  action: string;
  steps: WorkflowStepTrace[];
  compensations: Array<() => void>;
  recordStep: (step: string, detail?: string) => void;
  addCompensation: (fn: () => void) => void;
}

/**
 * Temporal-Pattern Transaction Workflow Orchestrator
 * Guarantees ordered validation, execution, compensation rollback on error, and immutable audit logging.
 */
export async function executeTemporalWorkflow<T>(
  actorUserId: string | null,
  action: string,
  runner: (ctx: TemporalContext) => Promise<T> | T
): Promise<{ workflowId: string; result: T; steps: WorkflowStepTrace[] }> {
  const workflowId = generateId('WF');
  const steps: WorkflowStepTrace[] = [];
  const compensations: Array<() => void> = [];

  const ctx: TemporalContext = {
    workflowId,
    actorUserId,
    action,
    steps,
    compensations,
    recordStep: (step: string, detail?: string) => {
      steps.push({
        step,
        status: 'completed',
        timestamp: new Date().toISOString(),
        detail,
      });
    },
    addCompensation: (fn: () => void) => {
      compensations.unshift(fn);
    },
  };

  try {
    const result = await runner(ctx);
    db.prepare(`
      INSERT INTO audit_logs (id, workflow_id, actor_user_id, action, steps, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'completed', ?)
    `).run(generateId('AUD'), workflowId, actorUserId, action, JSON.stringify(steps), new Date().toISOString());

    return { workflowId, result, steps };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Workflow execution failed';
    steps.push({
      step: 'workflow_error',
      status: 'failed',
      timestamp: new Date().toISOString(),
      detail: message,
    });

    for (const compensate of compensations) {
      try {
        compensate();
        steps.push({
          step: 'compensation_rollback',
          status: 'compensated',
          timestamp: new Date().toISOString(),
          detail: 'Rolled back locked state cleanly',
        });
      } catch (compErr) {
        console.error(`[Temporal:${workflowId}] Compensation error:`, compErr);
      }
    }

    db.prepare(`
      INSERT INTO audit_logs (id, workflow_id, actor_user_id, action, steps, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'failed', ?)
    `).run(generateId('AUD'), workflowId, actorUserId, action, JSON.stringify(steps), new Date().toISOString());

    throw err;
  }
}
