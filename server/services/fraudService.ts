import {
  DAILY_TRANSFER_LIMIT_KES,
  DAILY_WITHDRAWAL_LIMIT_KES,
  db,
  generateId,
} from '../db.ts';
import { kafkaBus } from './kafkaBus.ts';

function getTodayDateString(): string {
  return new Date().toISOString().slice(0, 10);
}

export function syncDailyLimitReset(userId: string): { dailyTransferred: number; dailyWithdrawn: number } {
  const today = getTodayDateString();
  const row = db
    .prepare('SELECT daily_transferred, daily_withdrawn, last_limit_reset FROM funding_wallets WHERE user_id = ?')
    .get(userId) as { daily_transferred: number; daily_withdrawn: number; last_limit_reset: string } | undefined;

  if (!row) {
    throw new Error('Funding wallet not found for user.');
  }

  if (row.last_limit_reset !== today) {
    db.prepare('UPDATE funding_wallets SET daily_transferred = 0, daily_withdrawn = 0, last_limit_reset = ? WHERE user_id = ?')
      .run(today, userId);
    return { dailyTransferred: 0, dailyWithdrawn: 0 };
  }

  return { dailyTransferred: row.daily_transferred, dailyWithdrawn: row.daily_withdrawn };
}

export function logFraudAlert(params: {
  userId: string | null;
  rule: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  details: string;
  amount?: number;
}): void {
  const id = generateId('FRD');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO fraud_logs (id, user_id, rule_triggered, severity, details, amount, resolved, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
  `).run(id, params.userId, params.rule, params.severity, params.details, params.amount ?? null, now);

  kafkaBus.publish('fraud.alert', {
    fraudLogId: id,
    userId: params.userId,
    rule: params.rule,
    severity: params.severity,
    details: params.details,
    amount: params.amount ?? 0,
  });
}

export function enforceTransferLimits(userId: string, amount: number): void {
  if (!Number.isFinite(amount) || amount <= 0) {
    logFraudAlert({
      userId,
      rule: 'ZERO_OR_NEGATIVE_TRANSFER',
      severity: 'medium',
      details: `Attempted invalid transfer amount: KES ${amount}`,
      amount,
    });
    throw new Error('Transfer amount must be greater than KES 0.');
  }

  const { dailyTransferred } = syncDailyLimitReset(userId);
  if (dailyTransferred + amount > DAILY_TRANSFER_LIMIT_KES) {
    logFraudAlert({
      userId,
      rule: 'DAILY_TRANSFER_LIMIT_EXCEEDED',
      severity: 'high',
      details: `Attempted KES ${amount.toLocaleString('en-KE')} transfer; daily total would reach KES ${(dailyTransferred + amount).toLocaleString('en-KE')} (Limit: KES ${DAILY_TRANSFER_LIMIT_KES.toLocaleString('en-KE')}).`,
      amount,
    });
    throw new Error(`Daily transfer limit of KES ${DAILY_TRANSFER_LIMIT_KES.toLocaleString('en-KE')} exceeded.`);
  }
}

export function enforceWithdrawalLimits(userId: string, amount: number): void {
  if (!Number.isFinite(amount) || amount <= 0) {
    logFraudAlert({
      userId,
      rule: 'ZERO_OR_NEGATIVE_WITHDRAWAL',
      severity: 'medium',
      details: `Attempted invalid withdrawal amount: KES ${amount}`,
      amount,
    });
    throw new Error('Withdrawal amount must be greater than KES 0.');
  }

  const { dailyWithdrawn } = syncDailyLimitReset(userId);
  if (dailyWithdrawn + amount > DAILY_WITHDRAWAL_LIMIT_KES) {
    logFraudAlert({
      userId,
      rule: 'DAILY_WITHDRAWAL_LIMIT_EXCEEDED',
      severity: 'high',
      details: `Attempted KES ${amount.toLocaleString('en-KE')} withdrawal; daily total would reach KES ${(dailyWithdrawn + amount).toLocaleString('en-KE')} (Limit: KES ${DAILY_WITHDRAWAL_LIMIT_KES.toLocaleString('en-KE')}).`,
      amount,
    });
    throw new Error(`Daily withdrawal limit of KES ${DAILY_WITHDRAWAL_LIMIT_KES.toLocaleString('en-KE')} exceeded.`);
  }
}
