import type { Server as SocketIOServer } from 'socket.io';
import { db, generateId, roundKes, SYSTEM_WALLETS, verifySecret } from '../db.ts';
import { appendToExplorer } from './explorerService.ts';
import { enforceTransferLimits, enforceWithdrawalLimits, logFraudAlert } from './fraudService.ts';
import { kafkaBus } from './kafkaBus.ts';
import { calculateP2PFee, postDoubleEntry } from './ledgerService.ts';
import { executeTemporalWorkflow } from './temporalEngine.ts';

let ioInstance: SocketIOServer | null = null;

export function bindTransferSocket(io: SocketIOServer): void {
  ioInstance = io;
}

export function emitBalanceUpdate(userId: string): void {
  if (!ioInstance) return;
  const f = db.prepare('SELECT available_balance, locked_balance, daily_transferred, daily_withdrawn FROM funding_wallets WHERE user_id = ?').get(userId) as
    | { available_balance: number; locked_balance: number; daily_transferred: number; daily_withdrawn: number }
    | undefined;
  const i = db.prepare('SELECT principal_balance, accrued_interest FROM interest_wallets WHERE user_id = ?').get(userId) as
    | { principal_balance: number; accrued_interest: number }
    | undefined;
  const af = db.prepare('SELECT float_balance, commission_balance FROM agent_float WHERE agent_id = (SELECT id FROM agents WHERE user_id = ?)').get(userId) as
    | { float_balance: number; commission_balance: number }
    | undefined;

  ioInstance.to(`user:${userId}`).emit('wallet:balance_updated', {
    userId,
    fundingBalance: f?.available_balance ?? 0,
    lockedBalance: f?.locked_balance ?? 0,
    interestBalance: i?.principal_balance ?? 0,
    accruedInterest: i?.accrued_interest ?? 0,
    dailyTransferred: f?.daily_transferred ?? 0,
    dailyWithdrawn: f?.daily_withdrawn ?? 0,
    floatBalance: af?.float_balance ?? null,
    commissionBalance: af?.commission_balance ?? null,
  });
}

export function resolveRecipient(identifier: string): {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  status: string;
  lookupMethod: 'phone' | 'email' | 'user_id' | 'qr';
} {
  let clean = identifier.trim();
  let lookupMethod: 'phone' | 'email' | 'user_id' | 'qr' = 'user_id';

  if (clean.startsWith('FLOATLINK:')) {
    clean = clean.replace('FLOATLINK:', '').trim();
    lookupMethod = 'qr';
  } else if (clean.includes('@')) {
    lookupMethod = 'email';
  } else if (/^\+?\d{9,15}$/.test(clean.replace(/\s+/g, ''))) {
    lookupMethod = 'phone';
    clean = clean.replace(/\s+/g, '');
  }

  const user = db
    .prepare(
      `SELECT id, full_name, email, phone, status FROM users
       WHERE LOWER(email) = LOWER(?) OR phone = ? OR id = ? LIMIT 1`
    )
    .get(clean, clean, clean) as { id: string; full_name: string; email: string; phone: string; status: string } | undefined;

  if (!user) {
    throw new Error('Recipient account not found. Verify phone number, email, User ID, or QR code.');
  }

  return { ...user, lookupMethod };
}

export async function executeP2PTransfer(params: {
  senderId: string;
  recipientIdentifier: string;
  amount: number;
  pin?: string;
  note?: string;
  skipPinCheck?: boolean;
  isScheduled?: boolean;
}) {
  const amt = roundKes(params.amount);

  return executeTemporalWorkflow(params.senderId, params.isScheduled ? 'scheduled_p2p_transfer' : 'p2p_transfer', (ctx) => {
    // 1. Validate request & lookup recipient
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new Error('Cannot send zero or negative amount.');
    }

    const sender = db
      .prepare('SELECT id, full_name, email, phone, status, pin_hash FROM users WHERE id = ?')
      .get(params.senderId) as
      | { id: string; full_name: string; email: string; phone: string; status: string; pin_hash: string }
      | undefined;

    if (!sender || sender.status !== 'active') {
      throw new Error('Sender account is suspended or inactive.');
    }

    if (!params.skipPinCheck) {
      if (!params.pin || !verifySecret(params.pin, sender.pin_hash)) {
        throw new Error('Invalid 4-digit transaction PIN.');
      }
    }
    ctx.recordStep('verify_identity', 'Sender account and PIN verified');

    const recipient = resolveRecipient(params.recipientIdentifier);
    if (recipient.id === sender.id) {
      logFraudAlert({
        userId: sender.id,
        rule: 'SELF_TRANSFER_BLOCKED',
        severity: 'low',
        details: 'User attempted to transfer funds to their own account.',
        amount: amt,
      });
      throw new Error('Self-transfers are not permitted.');
    }
    if (recipient.status !== 'active') {
      throw new Error('Recipient account is currently suspended.');
    }
    ctx.recordStep('validate_recipient', `Resolved ${recipient.full_name} via ${recipient.lookupMethod}`);

    // 2. Enforce daily KSH 2,000,000 limit
    enforceTransferLimits(sender.id, amt);
    ctx.recordStep('fraud_and_limits', 'Daily KSH 2,000,000 limit and anti-fraud rules passed');

    const fee = calculateP2PFee(amt);
    const totalDeduction = roundKes(amt + fee);
    const platformShare = roundKes(fee * 0.7);
    const commissionShare = roundKes(fee - platformShare);

    const senderWal = db
      .prepare('SELECT wallet_id, available_balance FROM funding_wallets WHERE user_id = ?')
      .get(sender.id) as { wallet_id: string; available_balance: number } | undefined;
    const recipientWal = db
      .prepare('SELECT wallet_id, available_balance FROM funding_wallets WHERE user_id = ?')
      .get(recipient.id) as { wallet_id: string; available_balance: number } | undefined;

    if (!senderWal || !recipientWal) {
      throw new Error('Funding wallet missing for sender or recipient.');
    }
    if (senderWal.available_balance < totalDeduction) {
      throw new Error(
        `Insufficient wallet balance. Required KES ${totalDeduction.toLocaleString('en-KE', { minimumFractionDigits: 2 })} (including KES ${fee.toFixed(2)} fee), available KES ${senderWal.available_balance.toLocaleString('en-KE', { minimumFractionDigits: 2 })}.`
      );
    }

    // 3. Lock funds step (with compensation)
    db.prepare('UPDATE funding_wallets SET locked_balance = locked_balance + ? WHERE wallet_id = ?').run(totalDeduction, senderWal.wallet_id);
    ctx.addCompensation(() => {
      db.prepare('UPDATE funding_wallets SET locked_balance = MAX(0, locked_balance - ?) WHERE wallet_id = ?').run(totalDeduction, senderWal.wallet_id);
    });
    ctx.recordStep('lock_funds', `Locked KES ${totalDeduction.toFixed(2)} on sender wallet`);

    const txId = generateId('TX');
    const txRef = `FL-P2P-${Date.now().toString().slice(-6)}-${txId.slice(-4)}`;
    const now = new Date().toISOString();

    kafkaBus.publish('transfer.initiated', {
      txId,
      txRef,
      senderId: sender.id,
      recipientId: recipient.id,
      amount: amt,
      fee,
    });
    kafkaBus.publish('transaction.created', { txId, txRef, type: 'p2p_transfer', amount: amt });

    // 4. Execute double-entry ledger atomically
    const balances = db.transaction(() => {
      db.prepare(`
        INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'KES', 'completed', ?, ?, ?, ?)
      `).run(
        txId,
        txRef,
        params.isScheduled ? 'scheduled_transfer' : 'p2p_transfer',
        sender.id,
        recipient.id,
        amt,
        fee,
        ctx.workflowId,
        JSON.stringify({ lookupMethod: recipient.lookupMethod, note: params.note || '' }),
        now,
        now
      );

      const legs = [
        { walletId: senderWal.wallet_id, entryType: 'debit' as const, amount: totalDeduction, description: `P2P transfer to ${recipient.full_name} (${txRef})` },
        { walletId: recipientWal.wallet_id, entryType: 'credit' as const, amount: amt, description: `P2P transfer from ${sender.full_name} (${txRef})` },
      ];
      if (platformShare > 0) {
        legs.push({ walletId: SYSTEM_WALLETS.REVENUE, entryType: 'credit' as const, amount: platformShare, description: `Transfer fee revenue (${txRef})` });
      }
      if (commissionShare > 0) {
        legs.push({ walletId: SYSTEM_WALLETS.COMMISSION_POOL, entryType: 'credit' as const, amount: commissionShare, description: `Transfer fee agent commission pool (${txRef})` });
      }

      const balAfter = postDoubleEntry(txId, legs);

      db.prepare('UPDATE funding_wallets SET locked_balance = MAX(0, locked_balance - ?), daily_transferred = daily_transferred + ? WHERE wallet_id = ?')
        .run(totalDeduction, amt, senderWal.wallet_id);

      db.prepare(`
        INSERT INTO transfers (id, transaction_id, sender_id, recipient_id, lookup_method, amount, fee, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(generateId('TRF'), txId, sender.id, recipient.id, recipient.lookupMethod, amt, fee, params.note || null, now);

      db.prepare(`
        INSERT INTO fees (id, transaction_id, fee_type, total_fee, platform_revenue, agent_commission, created_at)
        VALUES (?, ?, 'transfer', ?, ?, ?, ?)
      `).run(generateId('FEE'), txId, fee, platformShare, commissionShare, now);

      return balAfter;
    })();

    ctx.recordStep('update_ledger', 'Double-entry settlement & fee split recorded');

    const senderRemaining = balances[senderWal.wallet_id];

    // 5. Emit Kafka events (triggers Notification Service asynchronously)
    kafkaBus.publish('transfer.completed', {
      txId,
      txRef,
      senderId: sender.id,
      senderName: sender.full_name,
      senderPhone: sender.phone,
      recipientId: recipient.id,
      recipientName: recipient.full_name,
      recipientPhone: recipient.phone,
      amount: amt,
      fee,
      senderRemaining,
    });
    kafkaBus.publish('fee.deducted', { txId, txRef, fee, platformShare, commissionShare });
    kafkaBus.publish('transaction.completed', { txId, txRef, type: 'p2p_transfer', amount: amt });
    ctx.recordStep('emit_kafka_events', 'Published transfer.completed and fee.deducted to Kafka');

    // 6. Sync Explorer (OrbitDB + Redis + Socket.IO)
    appendToExplorer({
      id: txId,
      txRef,
      category: 'p2p_transfer',
      senderLabel: sender.full_name,
      receiverLabel: recipient.full_name,
      senderId: sender.id,
      receiverId: recipient.id,
      amount: amt,
      fee,
      status: 'completed',
      timestamp: now,
    });
    ctx.recordStep('sync_explorer', 'Appended to OrbitDB hash chain & broadcast via Socket.IO');

    emitBalanceUpdate(sender.id);
    emitBalanceUpdate(recipient.id);

    return {
      txId,
      txRef,
      amount: amt,
      fee,
      senderRemaining,
      recipientName: recipient.full_name,
      timestamp: now,
    };
  });
}

export async function executeDirectDeposit(params: { userId: string; amount: number; rail?: string }) {
  const amt = roundKes(params.amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new Error('Deposit amount must be greater than KES 0.');
  }

  return executeTemporalWorkflow(params.userId, 'direct_deposit', (ctx) => {
    const user = db.prepare('SELECT id, full_name, status FROM users WHERE id = ?').get(params.userId) as
      | { id: string; full_name: string; status: string }
      | undefined;
    if (!user || user.status !== 'active') throw new Error('Account is not active.');

    const fWal = db.prepare('SELECT wallet_id FROM funding_wallets WHERE user_id = ?').get(user.id) as { wallet_id: string } | undefined;
    if (!fWal) throw new Error('Funding wallet not found.');

    ctx.recordStep('validate_deposit', `Rail: ${params.rail || 'M-Pesa Express'}, Amount: KES ${amt}`);

    const txId = generateId('TX');
    const txRef = `FL-DEP-${Date.now().toString().slice(-6)}-${txId.slice(-4)}`;
    const now = new Date().toISOString();

    const balAfter = db.transaction(() => {
      db.prepare(`
        INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
        VALUES (?, ?, 'direct_deposit', ?, ?, ?, 0, 'KES', 'completed', ?, ?, ?, ?)
      `).run(txId, txRef, user.id, user.id, amt, ctx.workflowId, JSON.stringify({ rail: params.rail || 'M-Pesa Express' }), now, now);

      const res = postDoubleEntry(txId, [
        { walletId: SYSTEM_WALLETS.CLEARING, entryType: 'debit', amount: amt, description: `Direct rail clearing (${txRef})` },
        { walletId: fWal.wallet_id, entryType: 'credit', amount: amt, description: `Direct deposit via ${params.rail || 'M-Pesa Express'} (${txRef})` },
      ]);

      db.prepare(`
        INSERT INTO deposits (id, transaction_id, user_id, agent_id, source, amount, created_at)
        VALUES (?, ?, ?, NULL, 'direct', ?, ?)
      `).run(generateId('DEP'), txId, user.id, amt, now);

      return res;
    })();

    const updatedBalance = balAfter[fWal.wallet_id];
    ctx.recordStep('ledger_settled', `Credited KES ${amt.toFixed(2)}`);

    kafkaBus.publish('deposit.completed', {
      txId,
      txRef,
      userId: user.id,
      amount: amt,
      source: 'direct',
      updatedBalance,
    });
    kafkaBus.publish('transaction.completed', { txId, txRef, type: 'direct_deposit', amount: amt });

    appendToExplorer({
      id: txId,
      txRef,
      category: 'direct_deposit',
      senderLabel: params.rail || 'M-Pesa Settlement Rail',
      receiverLabel: user.full_name,
      senderId: 'SYSTEM_CLEARING',
      receiverId: user.id,
      amount: amt,
      fee: 0,
      status: 'completed',
      timestamp: now,
    });

    emitBalanceUpdate(user.id);
    return { txId, txRef, amount: amt, updatedBalance };
  });
}

export async function executeThirdPartyWithdrawal(params: { userId: string; amount: number; pin: string; destination?: string }) {
  const amt = roundKes(params.amount);

  return executeTemporalWorkflow(params.userId, 'third_party_withdrawal', (ctx) => {
    const user = db.prepare('SELECT id, full_name, status, pin_hash FROM users WHERE id = ?').get(params.userId) as
      | { id: string; full_name: string; status: string; pin_hash: string }
      | undefined;
    if (!user || user.status !== 'active') throw new Error('Account is not active.');
    if (!params.pin || !verifySecret(params.pin, user.pin_hash)) throw new Error('Invalid transaction PIN.');
    ctx.recordStep('verify_identity', 'PIN verified');

    enforceWithdrawalLimits(user.id, amt);
    ctx.recordStep('check_limits', 'Daily KSH 2,000,000 withdrawal limit verified');

    const fee = roundKes(amt * 0.01); // 1% third-party withdrawal fee
    const totalDebit = roundKes(amt + fee);
    const fWal = db.prepare('SELECT wallet_id, available_balance FROM funding_wallets WHERE user_id = ?').get(user.id) as
      | { wallet_id: string; available_balance: number }
      | undefined;
    if (!fWal || fWal.available_balance < totalDebit) {
      throw new Error(`Insufficient balance. Need KES ${totalDebit.toFixed(2)} (incl. 1% fee KES ${fee.toFixed(2)}).`);
    }

    const txId = generateId('TX');
    const txRef = `FL-WDR-${Date.now().toString().slice(-6)}-${txId.slice(-4)}`;
    const now = new Date().toISOString();

    const balAfter = db.transaction(() => {
      db.prepare(`
        INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
        VALUES (?, ?, 'third_party_withdrawal', ?, NULL, ?, ?, 'KES', 'completed', ?, ?, ?, ?)
      `).run(txId, txRef, user.id, amt, fee, ctx.workflowId, JSON.stringify({ destination: params.destination || 'Bank / M-Pesa' }), now, now);

      const res = postDoubleEntry(txId, [
        { walletId: fWal.wallet_id, entryType: 'debit', amount: totalDebit, description: `Third-party withdrawal (${txRef})` },
        { walletId: SYSTEM_WALLETS.CLEARING, entryType: 'credit', amount: amt, description: `External payout clearing (${txRef})` },
        { walletId: SYSTEM_WALLETS.REVENUE, entryType: 'credit', amount: fee, description: `1% third-party withdrawal fee (${txRef})` },
      ]);

      db.prepare('UPDATE funding_wallets SET daily_withdrawn = daily_withdrawn + ? WHERE wallet_id = ?').run(amt, fWal.wallet_id);

      db.prepare(`
        INSERT INTO withdrawals (id, transaction_id, user_id, agent_id, method, amount, fee, status, created_at)
        VALUES (?, ?, ?, NULL, 'third_party', ?, ?, 'completed', ?)
      `).run(generateId('WDR'), txId, user.id, amt, fee, now);

      db.prepare(`
        INSERT INTO fees (id, transaction_id, fee_type, total_fee, platform_revenue, agent_commission, created_at)
        VALUES (?, ?, 'withdrawal_third_party', ?, ?, 0, ?)
      `).run(generateId('FEE'), txId, fee, fee, now);

      return res;
    })();

    const remainingBalance = balAfter[fWal.wallet_id];
    ctx.recordStep('ledger_settled', `Withdrew KES ${amt.toFixed(2)}, fee KES ${fee.toFixed(2)}`);

    kafkaBus.publish('withdrawal.completed', {
      txId,
      txRef,
      userId: user.id,
      amount: amt,
      fee,
      method: 'third_party',
      remainingBalance,
    });
    kafkaBus.publish('transaction.completed', { txId, txRef, type: 'third_party_withdrawal', amount: amt });

    appendToExplorer({
      id: txId,
      txRef,
      category: 'third_party_withdrawal',
      senderLabel: user.full_name,
      receiverLabel: params.destination || 'M-Pesa / Bank Rail',
      senderId: user.id,
      receiverId: 'SYSTEM_CLEARING',
      amount: amt,
      fee,
      status: 'completed',
      timestamp: now,
    });

    emitBalanceUpdate(user.id);
    return { txId, txRef, amount: amt, fee, remainingBalance };
  });
}
