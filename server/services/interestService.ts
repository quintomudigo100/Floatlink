import { ANNUAL_INTEREST_RATE, db, generateId, roundKes, SYSTEM_WALLETS, verifySecret } from '../db.ts';
import { appendToExplorer } from './explorerService.ts';
import { kafkaBus } from './kafkaBus.ts';
import { postDoubleEntry } from './ledgerService.ts';
import { executeTemporalWorkflow } from './temporalEngine.ts';

/**
 * Formula: A = P(1 + r/365)^d where r = 0.15 (15% annual interest)
 */
export function computeCompoundInterest(principal: number, days: number): { finalAmount: number; interestEarned: number } {
  if (principal <= 0 || days <= 0) {
    return { finalAmount: principal, interestEarned: 0 };
  }
  const finalAmount = roundKes(principal * Math.pow(1 + ANNUAL_INTEREST_RATE / 365, days));
  const interestEarned = roundKes(finalAmount - principal);
  return { finalAmount, interestEarned };
}

export async function moveBetweenWallets(params: {
  userId: string;
  direction: 'funding_to_interest' | 'interest_to_funding';
  amount: number;
  pin?: string;
  skipPinCheck?: boolean;
}) {
  const amt = roundKes(params.amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new Error('Transfer amount must be greater than KES 0.');
  }

  return executeTemporalWorkflow(params.userId, `wallet_transfer:${params.direction}`, (ctx) => {
    ctx.recordStep('validate_request', `Direction ${params.direction}, Amount KES ${amt}`);

    const user = db.prepare('SELECT id, full_name, status, pin_hash FROM users WHERE id = ?').get(params.userId) as
      | { id: string; full_name: string; status: string; pin_hash: string }
      | undefined;
    if (!user || user.status !== 'active') {
      throw new Error('Account is not active.');
    }

    if (!params.skipPinCheck) {
      if (!params.pin || !verifySecret(params.pin, user.pin_hash)) {
        throw new Error('Invalid transaction PIN.');
      }
    }
    ctx.recordStep('verify_identity', 'User status and PIN verified');

    const fWal = db.prepare('SELECT wallet_id, available_balance FROM funding_wallets WHERE user_id = ?').get(params.userId) as
      | { wallet_id: string; available_balance: number }
      | undefined;
    const iWal = db.prepare('SELECT wallet_id, principal_balance FROM interest_wallets WHERE user_id = ?').get(params.userId) as
      | { wallet_id: string; principal_balance: number }
      | undefined;

    if (!fWal || !iWal) {
      throw new Error('User wallets not provisioned.');
    }

    if (params.direction === 'funding_to_interest' && fWal.available_balance < amt) {
      throw new Error(`Insufficient Funding Wallet balance (Available: KES ${fWal.available_balance.toFixed(2)})`);
    }
    if (params.direction === 'interest_to_funding' && iWal.principal_balance < amt) {
      throw new Error(`Insufficient Interest Wallet balance (Available: KES ${iWal.principal_balance.toFixed(2)})`);
    }
    ctx.recordStep('check_balance', 'Source wallet balance confirmed');

    const txId = generateId('TX');
    const txRef = `FL-WAL-${Date.now().toString().slice(-6)}-${txId.slice(-4)}`;
    const now = new Date().toISOString();

    const result = db.transaction(() => {
      db.prepare(`
        INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
        VALUES (?, ?, 'wallet_transfer', ?, ?, ?, 0, 'KES', 'completed', ?, ?, ?, ?)
      `).run(txId, txRef, params.userId, params.userId, amt, ctx.workflowId, JSON.stringify({ direction: params.direction }), now, now);

      const legs =
        params.direction === 'funding_to_interest'
          ? [
              { walletId: fWal.wallet_id, entryType: 'debit' as const, amount: amt, description: `Transfer to Interest Wallet (${txRef})` },
              { walletId: iWal.wallet_id, entryType: 'credit' as const, amount: amt, description: `Deposit from Funding Wallet (${txRef})` },
            ]
          : [
              { walletId: iWal.wallet_id, entryType: 'debit' as const, amount: amt, description: `Withdraw to Funding Wallet (${txRef})` },
              { walletId: fWal.wallet_id, entryType: 'credit' as const, amount: amt, description: `Transfer from Interest Wallet (${txRef})` },
            ];

      return postDoubleEntry(txId, legs);
    })();

    ctx.recordStep('update_ledger', 'Double-entry internal wallet transfer settled');

    return {
      txId,
      txRef,
      fundingBalance: result[fWal.wallet_id] ?? fWal.available_balance,
      interestBalance: result[iWal.wallet_id] ?? iWal.principal_balance,
    };
  });
}

export async function runInterestAccrualForUser(userId: string, days = 1) {
  const safeDays = Math.max(1, Math.min(365, Math.floor(days)));

  return executeTemporalWorkflow(userId, 'interest_accrual', (ctx) => {
    ctx.recordStep('validate_accrual', `Calculating 15% p.a. compound interest for ${safeDays} day(s)`);
    const iWal = db
      .prepare('SELECT wallet_id, principal_balance, accrued_interest FROM interest_wallets WHERE user_id = ?')
      .get(userId) as { wallet_id: string; principal_balance: number; accrued_interest: number } | undefined;

    if (!iWal || iWal.principal_balance <= 0) {
      throw new Error('Interest wallet has zero principal balance to accrue.');
    }

    const { finalAmount, interestEarned } = computeCompoundInterest(iWal.principal_balance, safeDays);
    if (interestEarned <= 0) {
      throw new Error('Accrued interest for this period is below KES 0.01.');
    }

    const txId = generateId('TX');
    const txRef = `FL-INT-${Date.now().toString().slice(-6)}-${txId.slice(-4)}`;
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(`
        INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
        VALUES (?, ?, 'interest_accrual', ?, ?, ?, 0, 'KES', 'completed', ?, ?, ?, ?)
      `).run(txId, txRef, userId, userId, interestEarned, ctx.workflowId, JSON.stringify({ days: safeDays, rate: ANNUAL_INTEREST_RATE }), now, now);

      postDoubleEntry(txId, [
        { walletId: SYSTEM_WALLETS.TREASURY, entryType: 'debit', amount: interestEarned, description: `15% APY interest payout (${txRef})` },
        { walletId: iWal.wallet_id, entryType: 'credit', amount: interestEarned, description: `${safeDays}-day compound interest @ 15% p.a.` },
      ]);

      db.prepare('UPDATE interest_wallets SET accrued_interest = accrued_interest + ?, last_accrual_at = ?, updated_at = ? WHERE wallet_id = ?')
        .run(interestEarned, now, now, iWal.wallet_id);

      db.prepare(`
        INSERT INTO interest_logs (id, user_id, transaction_id, principal_before, days_accrued, interest_amount, principal_after, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(generateId('ILG'), userId, txId, iWal.principal_balance, safeDays, interestEarned, finalAmount, now);
    })();

    ctx.recordStep('ledger_posted', `Credited KES ${interestEarned.toFixed(2)} compound interest`);

    kafkaBus.publish('interest.accrued', {
      userId,
      txRef,
      days: safeDays,
      interestAmount: interestEarned,
      newBalance: finalAmount,
    });

    appendToExplorer({
      id: txId,
      txRef,
      category: 'float_operation',
      senderLabel: 'FloatLink Yield Treasury',
      receiverLabel: `Interest Wallet (${userId})`,
      senderId: 'SYSTEM_TREASURY',
      receiverId: userId,
      amount: interestEarned,
      fee: 0,
      status: 'completed',
      timestamp: now,
    });

    return { txId, txRef, interestEarned, newBalance: finalAmount, days: safeDays };
  });
}
