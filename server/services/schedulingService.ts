import { db, generateId, roundKes, verifySecret } from '../db.ts';
import { executeP2PTransfer, resolveRecipient } from './transferService.ts';

let workerInterval: ReturnType<typeof setInterval> | null = null;

function computeNextRun(cadence: string, fromDate: Date): string {
  const next = new Date(fromDate.getTime());
  if (cadence === 'daily') next.setDate(next.getDate() + 1);
  else if (cadence === 'weekly') next.setDate(next.getDate() + 7);
  else if (cadence === 'monthly') next.setMonth(next.getMonth() + 1);
  return next.toISOString();
}

export function scheduleTransferJob(params: {
  senderId: string;
  recipientIdentifier: string;
  amount: number;
  cadence: 'once' | 'daily' | 'weekly' | 'monthly';
  runAt?: string;
  pin: string;
  note?: string;
}) {
  const amt = roundKes(params.amount);
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('Scheduled amount must be greater than KES 0.');

  const sender = db.prepare('SELECT id, pin_hash, status FROM users WHERE id = ?').get(params.senderId) as
    | { id: string; pin_hash: string; status: string }
    | undefined;
  if (!sender || sender.status !== 'active') throw new Error('Account inactive.');
  if (!verifySecret(params.pin, sender.pin_hash)) throw new Error('Invalid transaction PIN.');

  const recipient = resolveRecipient(params.recipientIdentifier);
  if (recipient.id === sender.id) throw new Error('Cannot schedule transfer to yourself.');

  const nextRun = params.runAt ? new Date(params.runAt) : new Date(Date.now() + 15_000);
  if (Number.isNaN(nextRun.getTime())) throw new Error('Invalid schedule timestamp.');

  const id = generateId('SCH');
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO scheduled_transfers (id, sender_id, recipient_identifier, recipient_id, amount, cadence, next_run_at, status, attempts, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', 0, ?, ?)
  `).run(id, sender.id, params.recipientIdentifier, recipient.id, amt, params.cadence, nextRun.toISOString(), params.note || null, now);

  return {
    id,
    recipientName: recipient.full_name,
    amount: amt,
    cadence: params.cadence,
    nextRunAt: nextRun.toISOString(),
    status: 'scheduled',
  };
}

export function cancelScheduledJob(userId: string, jobId: string) {
  const job = db.prepare('SELECT id, sender_id FROM scheduled_transfers WHERE id = ?').get(jobId) as
    | { id: string; sender_id: string }
    | undefined;
  if (!job || job.sender_id !== userId) throw new Error('Scheduled transfer not found.');
  db.prepare("UPDATE scheduled_transfers SET status = 'paused' WHERE id = ?").run(jobId);
  return { id: jobId, status: 'paused' };
}

export async function processDueScheduledJobs(): Promise<void> {
  const nowIso = new Date().toISOString();
  const dueJobs = db
    .prepare("SELECT * FROM scheduled_transfers WHERE status = 'scheduled' AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT 10")
    .all(nowIso) as Array<{
    id: string;
    sender_id: string;
    recipient_identifier: string;
    recipient_id: string;
    amount: number;
    cadence: 'once' | 'daily' | 'weekly' | 'monthly';
    next_run_at: string;
    attempts: number;
    note: string | null;
  }>;

  for (const job of dueJobs) {
    db.prepare("UPDATE scheduled_transfers SET status = 'processing' WHERE id = ?").run(job.id);
    try {
      await executeP2PTransfer({
        senderId: job.sender_id,
        recipientIdentifier: job.recipient_id,
        amount: job.amount,
        note: job.note ? `[Scheduled] ${job.note}` : `[Scheduled ${job.cadence}]`,
        skipPinCheck: true,
        isScheduled: true,
      });

      if (job.cadence === 'once') {
        db.prepare("UPDATE scheduled_transfers SET status = 'completed', attempts = attempts + 1, last_error = NULL WHERE id = ?").run(job.id);
      } else {
        const nextRun = computeNextRun(job.cadence, new Date());
        db.prepare("UPDATE scheduled_transfers SET status = 'scheduled', next_run_at = ?, attempts = 0, last_error = NULL WHERE id = ?")
          .run(nextRun, job.id);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Execution failed';
      const nextAttempts = job.attempts + 1;
      if (nextAttempts >= 3) {
        db.prepare("UPDATE scheduled_transfers SET status = 'dlq', attempts = ?, last_error = ? WHERE id = ?")
          .run(nextAttempts, msg, job.id);
      } else {
        const retryAt = new Date(Date.now() + 10_000 * nextAttempts).toISOString();
        db.prepare("UPDATE scheduled_transfers SET status = 'scheduled', next_run_at = ?, attempts = ?, last_error = ? WHERE id = ?")
          .run(retryAt, nextAttempts, msg, job.id);
      }
    }
  }
}

export function startBullMQSchedulerWorker(): void {
  if (workerInterval) return;
  workerInterval = setInterval(() => {
    void processDueScheduledJobs();
  }, 2500);
}
