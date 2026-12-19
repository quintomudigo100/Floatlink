import crypto from 'crypto';
import {
  AGENT_FLOAT_DISCOUNT,
  AGENT_MIN_FLOAT_KES,
  AGENT_REG_FEE_KES,
  FLOAT_CAP_KES,
  db,
  generateId,
  roundKes,
  sha256,
  SYSTEM_WALLETS,
  verifySecret,
} from '../db.ts';
import { appendToExplorer } from './explorerService.ts';
import { enforceWithdrawalLimits } from './fraudService.ts';
import { kafkaBus } from './kafkaBus.ts';
import { getCirculatingFloat, getTreasuryBalance, postDoubleEntry } from './ledgerService.ts';
import { executeTemporalWorkflow } from './temporalEngine.ts';
import { emitBalanceUpdate, resolveRecipient } from './transferService.ts';

function requireAdmin(userId: string) {
  const user = db.prepare('SELECT id, full_name, role, status FROM users WHERE id = ?').get(userId) as
    | { id: string; full_name: string; role: string; status: string }
    | undefined;
  if (!user || user.role !== 'admin' || user.status !== 'active') {
    throw new Error('Unauthorized: Admin privileges required.');
  }
  return user;
}

export async function applyForAgent(
  userId: string,
  params: { businessName: string; county: string; locationDetail: string; nationalId: string; pin: string }
) {
  return executeTemporalWorkflow(userId, 'agent_application', (ctx) => {
    const user = db.prepare('SELECT id, full_name, role, status, pin_hash FROM users WHERE id = ?').get(userId) as
      | { id: string; full_name: string; role: string; status: string; pin_hash: string }
      | undefined;
    if (!user || user.status !== 'active') throw new Error('Account is not active.');
    if (!verifySecret(params.pin, user.pin_hash)) throw new Error('Invalid transaction PIN.');

    const existingApp = db
      .prepare("SELECT id, status FROM agent_applications WHERE user_id = ? AND status IN ('pending_approval', 'approved_awaiting_float', 'active')")
      .get(userId) as { id: string; status: string } | undefined;
    if (existingApp) {
      throw new Error(`You already have an agent application (${existingApp.status.replace(/_/g, ' ')}).`);
    }

    const fWal = db.prepare('SELECT wallet_id, available_balance FROM funding_wallets WHERE user_id = ?').get(userId) as
      | { wallet_id: string; available_balance: number }
      | undefined;
    if (!fWal || fWal.available_balance < AGENT_REG_FEE_KES) {
      throw new Error(`Insufficient balance for KSH ${AGENT_REG_FEE_KES.toLocaleString('en-KE')} agent registration fee.`);
    }

    ctx.recordStep('validate_kyc', `Business: ${params.businessName}, County: ${params.county}`);

    const txId = generateId('TX');
    const txRef = `FL-AREG-${Date.now().toString().slice(-6)}`;
    const appId = generateId('APP');
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(`
        INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
        VALUES (?, ?, 'agent_reg_fee', ?, NULL, ?, ?, 'KES', 'completed', ?, ?, ?, ?)
      `).run(txId, txRef, userId, AGENT_REG_FEE_KES, AGENT_REG_FEE_KES, ctx.workflowId, JSON.stringify({ businessName: params.businessName }), now, now);

      postDoubleEntry(txId, [
        { walletId: fWal.wallet_id, entryType: 'debit', amount: AGENT_REG_FEE_KES, description: `Agent registration fee (${txRef})` },
        { walletId: SYSTEM_WALLETS.REVENUE, entryType: 'credit', amount: AGENT_REG_FEE_KES, description: `Agent registration fee revenue (${txRef})` },
      ]);

      db.prepare('UPDATE users SET national_id = ?, kyc_verified = 1, updated_at = ? WHERE id = ?')
        .run(params.nationalId, now, userId);

      db.prepare(`
        INSERT INTO agent_applications (id, user_id, business_name, county, location_detail, national_id, registration_fee_paid, registration_tx_id, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?)
      `).run(appId, userId, params.businessName, params.county, params.locationDetail, params.nationalId, AGENT_REG_FEE_KES, txId, now, now);

      db.prepare(`
        INSERT INTO fees (id, transaction_id, fee_type, total_fee, platform_revenue, agent_commission, created_at)
        VALUES (?, ?, 'agent_registration', ?, ?, 0, ?)
      `).run(generateId('FEE'), txId, AGENT_REG_FEE_KES, AGENT_REG_FEE_KES, now);
    })();

    ctx.recordStep('fee_deducted', `Deducted KES ${AGENT_REG_FEE_KES} registration fee`);
    emitBalanceUpdate(userId);

    return { applicationId: appId, status: 'pending_approval', feePaid: AGENT_REG_FEE_KES, txRef };
  });
}

export async function adminReviewAgentApplication(
  adminUserId: string,
  applicationId: string,
  decision: 'approve' | 'reject',
  note?: string
) {
  requireAdmin(adminUserId);

  return executeTemporalWorkflow(adminUserId, `admin_agent_review:${decision}`, (ctx) => {
    const app = db.prepare('SELECT * FROM agent_applications WHERE id = ?').get(applicationId) as
      | { id: string; user_id: string; business_name: string; county: string; status: string }
      | undefined;

    if (!app) throw new Error('Agent application not found.');
    if (app.status !== 'pending_approval') {
      throw new Error(`Application already processed (${app.status}).`);
    }

    const now = new Date().toISOString();

    if (decision === 'reject') {
      db.prepare(`
        UPDATE agent_applications SET status = 'rejected', reviewed_by = ?, review_note = ?, updated_at = ? WHERE id = ?
      `).run(adminUserId, note || 'Application declined by administrator', now, applicationId);
      ctx.recordStep('rejected', 'Application declined');
      return { applicationId, status: 'rejected' };
    }

    const agentId = generateId('AGT');
    const agentCode = `FL-AGT-${Math.floor(1000 + Math.random() * 9000)}`;
    const floatWalId = generateId('WAL_AF');
    const commWalId = generateId('WAL_AC');

    db.transaction(() => {
      db.prepare(`
        UPDATE agent_applications SET status = 'approved_awaiting_float', reviewed_by = ?, review_note = ?, updated_at = ? WHERE id = ?
      `).run(adminUserId, note || 'Approved — purchase minimum KSH 50,000 float to activate', now, applicationId);

      db.prepare(`
        INSERT INTO agents (id, user_id, agent_code, business_name, county, status, commission_rate, total_commission_earned, created_at)
        VALUES (?, ?, ?, ?, ?, 'pending_float', 0.005, 0, ?)
      `).run(agentId, app.user_id, agentCode, app.business_name, app.county, now);

      db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, ?, 'agent_float', 'KES', 0, 'active', ?)`)
        .run(floatWalId, app.user_id, now);
      db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, ?, 'agent_commission', 'KES', 0, 'active', ?)`)
        .run(commWalId, app.user_id, now);
      db.prepare(`INSERT INTO agent_float (wallet_id, agent_id, float_balance, commission_balance, updated_at) VALUES (?, ?, 0, 0, ?)`)
        .run(floatWalId, agentId, now);
    })();

    ctx.recordStep('approved', `Agent ${agentCode} provisioned; awaiting minimum float purchase`);
    kafkaBus.publish('wallet.created', { userId: app.user_id, agentId, agentCode, floatWalId });
    emitBalanceUpdate(app.user_id);

    return { applicationId, agentId, agentCode, status: 'approved_awaiting_float' };
  });
}

export async function purchaseAgentFloat(userId: string, floatAmount: number, pin: string) {
  const amt = roundKes(floatAmount);
  if (!Number.isFinite(amt) || amt < AGENT_MIN_FLOAT_KES) {
    throw new Error(`Minimum float purchase is KES ${AGENT_MIN_FLOAT_KES.toLocaleString('en-KE')}.`);
  }

  return executeTemporalWorkflow(userId, 'agent_float_purchase', (ctx) => {
    const user = db.prepare('SELECT id, full_name, status, pin_hash FROM users WHERE id = ?').get(userId) as
      | { id: string; full_name: string; status: string; pin_hash: string }
      | undefined;
    if (!user || user.status !== 'active') throw new Error('Account is not active.');
    if (!verifySecret(pin, user.pin_hash)) throw new Error('Invalid transaction PIN.');

    const agent = db.prepare('SELECT id, agent_code, business_name, status FROM agents WHERE user_id = ?').get(userId) as
      | { id: string; agent_code: string; business_name: string; status: string }
      | undefined;
    if (!agent) throw new Error('You must have an approved Agent profile before purchasing float.');
    if (agent.status === 'suspended') throw new Error('Agent account is suspended.');

    if (getCirculatingFloat() + amt > FLOAT_CAP_KES) {
      throw new Error('Platform KSH 1 Trillion liquidity cap reached.');
    }

    const amountPaid = roundKes(amt * (1 - AGENT_FLOAT_DISCOUNT)); // 10% discount -> Pay 90%
    const fWal = db.prepare('SELECT wallet_id, available_balance FROM funding_wallets WHERE user_id = ?').get(userId) as
      | { wallet_id: string; available_balance: number }
      | undefined;
    if (!fWal || fWal.available_balance < amountPaid) {
      throw new Error(`Insufficient Funding Wallet balance. You need KES ${amountPaid.toLocaleString('en-KE')} (10% discount on KES ${amt.toLocaleString('en-KE')} float).`);
    }

    const txId = generateId('TX');
    const txRef = `FL-FLT-${Date.now().toString().slice(-6)}`;
    const purchaseId = generateId('FP');
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(`
        INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
        VALUES (?, ?, 'float_purchase', ?, NULL, ?, 0, 'KES', 'completed', ?, ?, ?, ?)
      `).run(txId, txRef, userId, amountPaid, ctx.workflowId, JSON.stringify({ floatFaceValue: amt, discount: '10%' }), now, now);

      postDoubleEntry(txId, [
        { walletId: fWal.wallet_id, entryType: 'debit', amount: amountPaid, description: `Float purchase payment (90% of KES ${amt})` },
        { walletId: SYSTEM_WALLETS.REVENUE, entryType: 'credit', amount: amountPaid, description: `Float purchase proceeds (${txRef})` },
      ]);

      db.prepare(`
        INSERT INTO float_purchases (id, agent_id, user_id, float_amount, discount_rate, amount_paid, payment_tx_id, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_admin_credit', ?)
      `).run(purchaseId, agent.id, userId, amt, AGENT_FLOAT_DISCOUNT, amountPaid, txId, now);
    })();

    ctx.recordStep('payment_settled', `Paid KES ${amountPaid.toLocaleString('en-KE')} for KES ${amt.toLocaleString('en-KE')} float (pending Admin credit)`);
    kafkaBus.publish('agent.float.purchase', { purchaseId, agentId: agent.id, userId, floatAmount: amt, amountPaid });
    emitBalanceUpdate(userId);

    return { purchaseId, floatAmount: amt, amountPaid, status: 'pending_admin_credit', txRef };
  });
}

export async function adminCreditFloatPurchase(adminUserId: string, purchaseId: string) {
  requireAdmin(adminUserId);

  return executeTemporalWorkflow(adminUserId, 'admin_credit_float_purchase', (ctx) => {
    const fp = db.prepare('SELECT * FROM float_purchases WHERE id = ?').get(purchaseId) as
      | { id: string; agent_id: string; user_id: string; float_amount: number; amount_paid: number; status: string }
      | undefined;
    if (!fp) throw new Error('Float purchase record not found.');
    if (fp.status !== 'pending_admin_credit') throw new Error(`Purchase already ${fp.status}.`);

    if (getTreasuryBalance() < fp.float_amount) {
      throw new Error('Insufficient System Treasury liquidity.');
    }

    const agentWal = db
      .prepare('SELECT wallet_id FROM agent_float WHERE agent_id = ?')
      .get(fp.agent_id) as { wallet_id: string } | undefined;
    const agent = db.prepare('SELECT business_name FROM agents WHERE id = ?').get(fp.agent_id) as { business_name: string } | undefined;
    if (!agentWal || !agent) throw new Error('Agent float wallet not found.');

    const txId = generateId('TX');
    const txRef = `FL-FCR-${Date.now().toString().slice(-6)}`;
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(`
        INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
        VALUES (?, ?, 'treasury_transfer', ?, ?, ?, 0, 'KES', 'completed', ?, ?, ?, ?)
      `).run(txId, txRef, adminUserId, fp.user_id, fp.float_amount, ctx.workflowId, JSON.stringify({ purchaseId }), now, now);

      postDoubleEntry(txId, [
        { walletId: SYSTEM_WALLETS.TREASURY, entryType: 'debit', amount: fp.float_amount, description: `Treasury float issuance to ${agent.business_name} (${txRef})` },
        { walletId: agentWal.wallet_id, entryType: 'credit', amount: fp.float_amount, description: `Agent float credited (${txRef})` },
      ]);

      db.prepare("UPDATE float_purchases SET status = 'credited', credit_tx_id = ? WHERE id = ?").run(txId, fp.id);
      db.prepare("UPDATE agents SET status = 'active' WHERE id = ?").run(fp.agent_id);
      db.prepare("UPDATE agent_applications SET status = 'active', updated_at = ? WHERE user_id = ? AND status = 'approved_awaiting_float'").run(now, fp.user_id);
      db.prepare("UPDATE users SET role = CASE WHEN role = 'admin' THEN 'admin' ELSE 'agent' END, updated_at = ? WHERE id = ?").run(now, fp.user_id);
    })();

    ctx.recordStep('float_credited', `Credited KES ${fp.float_amount.toLocaleString('en-KE')} to agent and activated account`);
    kafkaBus.publish('agent.float.transfer', { txRef, agentId: fp.agent_id, userId: fp.user_id, amount: fp.float_amount });

    appendToExplorer({
      id: txId,
      txRef,
      category: 'float_operation',
      senderLabel: 'FloatLink Central Treasury',
      receiverLabel: agent.business_name,
      senderId: adminUserId,
      receiverId: fp.user_id,
      agentName: agent.business_name,
      amount: fp.float_amount,
      fee: 0,
      status: 'completed',
      timestamp: now,
    });

    emitBalanceUpdate(fp.user_id);
    return { purchaseId, txRef, floatCredited: fp.float_amount, agentActivated: true };
  });
}

export async function agentCashIn(agentUserId: string, params: { targetIdentifier: string; amount: number; pin: string }) {
  const amt = roundKes(params.amount);
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('Cash-in amount must be greater than KES 0.');

  return executeTemporalWorkflow(agentUserId, 'agent_cash_in', (ctx) => {
    const agentUser = db.prepare('SELECT id, full_name, status, pin_hash FROM users WHERE id = ?').get(agentUserId) as
      | { id: string; full_name: string; status: string; pin_hash: string }
      | undefined;
    if (!agentUser || agentUser.status !== 'active') throw new Error('Agent user inactive.');
    if (!verifySecret(params.pin, agentUser.pin_hash)) throw new Error('Invalid agent PIN.');

    const agent = db.prepare("SELECT id, business_name, status, commission_rate FROM agents WHERE user_id = ?").get(agentUserId) as
      | { id: string; business_name: string; status: string; commission_rate: number }
      | undefined;
    if (!agent || agent.status !== 'active') throw new Error('Active Agent status required for Cash-In.');

    const agentFloat = db.prepare('SELECT wallet_id, float_balance FROM agent_float WHERE agent_id = ?').get(agent.id) as
      | { wallet_id: string; float_balance: number }
      | undefined;
    const agentCommWal = db.prepare("SELECT id FROM wallets WHERE user_id = ? AND wallet_type = 'agent_commission'").get(agentUserId) as
      | { id: string }
      | undefined;

    if (!agentFloat || agentFloat.float_balance < amt) {
      throw new Error(`Insufficient Agent Float balance (Available: KES ${agentFloat?.float_balance.toFixed(2) ?? 0}).`);
    }

    const target = resolveRecipient(params.targetIdentifier);
    if (target.id === agentUserId) throw new Error('Agent cannot perform cash-in to self.');
    if (target.status !== 'active') throw new Error('Target customer account is suspended.');

    const targetWal = db.prepare('SELECT wallet_id FROM funding_wallets WHERE user_id = ?').get(target.id) as { wallet_id: string } | undefined;
    if (!targetWal) throw new Error('Customer funding wallet not found.');

    const commission = roundKes(amt * (agent.commission_rate || 0.005));
    const txId = generateId('TX');
    const txRef = `FL-CIN-${Date.now().toString().slice(-6)}`;
    const now = new Date().toISOString();

    const balAfter = db.transaction(() => {
      db.prepare(`
        INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
        VALUES (?, ?, 'agent_cash_in', ?, ?, ?, 0, 'KES', 'completed', ?, ?, ?, ?)
      `).run(txId, txRef, agentUserId, target.id, amt, ctx.workflowId, JSON.stringify({ agentId: agent.id, commission }), now, now);

      const legs = [
        { walletId: agentFloat.wallet_id, entryType: 'debit' as const, amount: amt, description: `Cash-in float debit for ${target.full_name} (${txRef})` },
        { walletId: targetWal.wallet_id, entryType: 'credit' as const, amount: amt, description: `Agent Cash-In from ${agent.business_name} (${txRef})` },
      ];

      if (commission > 0 && agentCommWal) {
        legs.push({ walletId: SYSTEM_WALLETS.TREASURY, entryType: 'debit' as const, amount: commission, description: `Agent Cash-In commission payout (${txRef})` });
        legs.push({ walletId: agentCommWal.id, entryType: 'credit' as const, amount: commission, description: `Cash-In commission earned (${txRef})` });
      }

      const res = postDoubleEntry(txId, legs);

      if (commission > 0) {
        db.prepare('UPDATE agents SET total_commission_earned = total_commission_earned + ? WHERE id = ?').run(commission, agent.id);
      }

      db.prepare(`
        INSERT INTO deposits (id, transaction_id, user_id, agent_id, source, amount, created_at)
        VALUES (?, ?, ?, ?, 'agent', ?, ?)
      `).run(generateId('DEP'), txId, target.id, agent.id, amt, now);

      return res;
    })();

    const customerBalance = balAfter[targetWal.wallet_id];
    ctx.recordStep('cash_in_settled', `Credited KES ${amt.toFixed(2)} to ${target.full_name}; earned KES ${commission.toFixed(2)} commission`);

    kafkaBus.publish('agent.cash_in', { txId, txRef, agentId: agent.id, userId: target.id, amount: amt, commission });
    kafkaBus.publish('deposit.completed', {
      txId,
      txRef,
      userId: target.id,
      amount: amt,
      source: 'agent',
      agentName: agent.business_name,
      updatedBalance: customerBalance,
    });

    appendToExplorer({
      id: txId,
      txRef,
      category: 'agent_deposit',
      senderLabel: agent.business_name,
      receiverLabel: target.full_name,
      senderId: agentUserId,
      receiverId: target.id,
      agentName: agent.business_name,
      amount: amt,
      fee: 0,
      status: 'completed',
      timestamp: now,
    });

    emitBalanceUpdate(agentUserId);
    emitBalanceUpdate(target.id);

    return { txId, txRef, amount: amt, commission, customerName: target.full_name, customerBalance };
  });
}

export async function requestAgentCashOutOtp(userId: string, params: { amount: number; pin: string }) {
  const amt = roundKes(params.amount);
  const user = db.prepare('SELECT id, full_name, status, pin_hash FROM users WHERE id = ?').get(userId) as
    | { id: string; full_name: string; status: string; pin_hash: string }
    | undefined;
  if (!user || user.status !== 'active') throw new Error('Account inactive.');
  if (!verifySecret(params.pin, user.pin_hash)) throw new Error('Invalid transaction PIN.');

  enforceWithdrawalLimits(userId, amt);

  const fee = roundKes(amt * 0.02); // 2% agent withdrawal fee
  const totalRequired = roundKes(amt + fee);
  const fWal = db.prepare('SELECT available_balance FROM funding_wallets WHERE user_id = ?').get(userId) as
    | { available_balance: number }
    | undefined;
  if (!fWal || fWal.available_balance < totalRequired) {
    throw new Error(`Insufficient balance. Need KES ${totalRequired.toFixed(2)} (incl. 2% agent fee KES ${fee.toFixed(2)}).`);
  }

  const otpCode = String(crypto.randomInt(100000, 999999));
  const withdrawalId = generateId('WDR');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();

  db.prepare(`
    INSERT INTO withdrawals (id, transaction_id, user_id, agent_id, method, amount, fee, otp_hash, otp_expires_at, status, created_at)
    VALUES (?, NULL, ?, NULL, 'agent', ?, ?, ?, ?, 'awaiting_otp', ?)
  `).run(withdrawalId, userId, amt, fee, sha256(otpCode), expiresAt, now.toISOString());

  db.prepare(`
    INSERT INTO notifications (id, user_id, channel, kafka_topic, subject, body, status, attempts, metadata, created_at)
    VALUES (?, ?, 'sms', 'agent.cash_out', ?, ?, 'sent', 1, ?, ?)
  `).run(
    generateId('NTF'),
    userId,
    `Agent Withdrawal OTP: ${otpCode}`,
    `Present withdrawal ID ${withdrawalId} and OTP ${otpCode} to a FloatLink Agent to withdraw KES ${amt.toFixed(2)} (Fee: KES ${fee.toFixed(2)}). Valid for 10 mins.`,
    JSON.stringify({ withdrawalId, otpCode }),
    now.toISOString()
  );

  return { withdrawalId, otpCode, amount: amt, fee, expiresAt };
}

export async function agentCompleteCashOut(agentUserId: string, params: { withdrawalId: string; otpCode: string; pin: string }) {
  return executeTemporalWorkflow(agentUserId, 'agent_cash_out', (ctx) => {
    const agentUser = db.prepare('SELECT id, full_name, status, pin_hash FROM users WHERE id = ?').get(agentUserId) as
      | { id: string; full_name: string; status: string; pin_hash: string }
      | undefined;
    if (!agentUser || agentUser.status !== 'active') throw new Error('Agent inactive.');
    if (!verifySecret(params.pin, agentUser.pin_hash)) throw new Error('Invalid agent PIN.');

    const agent = db.prepare("SELECT id, business_name, status FROM agents WHERE user_id = ?").get(agentUserId) as
      | { id: string; business_name: string; status: string }
      | undefined;
    if (!agent || agent.status !== 'active') throw new Error('Active Agent profile required.');

    const agentFloat = db.prepare('SELECT wallet_id FROM agent_float WHERE agent_id = ?').get(agent.id) as { wallet_id: string } | undefined;
    const agentCommWal = db.prepare("SELECT id FROM wallets WHERE user_id = ? AND wallet_type = 'agent_commission'").get(agentUserId) as
      | { id: string }
      | undefined;
    if (!agentFloat || !agentCommWal) throw new Error('Agent wallets missing.');

    const wdr = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(params.withdrawalId.trim()) as
      | { id: string; user_id: string; amount: number; fee: number; otp_hash: string; otp_expires_at: string; status: string }
      | undefined;

    if (!wdr) throw new Error('Withdrawal request not found.');
    if (wdr.status !== 'awaiting_otp') throw new Error(`Withdrawal already ${wdr.status}.`);
    if (new Date(wdr.otp_expires_at).getTime() < Date.now()) {
      db.prepare("UPDATE withdrawals SET status = 'expired' WHERE id = ?").run(wdr.id);
      throw new Error('OTP has expired. Customer must generate a new cash-out OTP.');
    }
    if (sha256(params.otpCode.trim()) !== wdr.otp_hash) {
      throw new Error('Invalid customer OTP code.');
    }
    if (wdr.user_id === agentUserId) {
      throw new Error('Agent cannot process cash-out for their own user account.');
    }

    const customer = db.prepare('SELECT id, full_name FROM users WHERE id = ?').get(wdr.user_id) as { id: string; full_name: string };
    const custWal = db.prepare('SELECT wallet_id, available_balance FROM funding_wallets WHERE user_id = ?').get(wdr.user_id) as
      | { wallet_id: string; available_balance: number }
      | undefined;

    const totalDebit = roundKes(wdr.amount + wdr.fee);
    if (!custWal || custWal.available_balance < totalDebit) {
      throw new Error('Customer funding balance is insufficient to cover amount + 2% fee.');
    }

    const agentCommission = roundKes(wdr.fee * 0.5);
    const platformShare = roundKes(wdr.fee - agentCommission);
    const txId = generateId('TX');
    const txRef = `FL-COT-${Date.now().toString().slice(-6)}`;
    const now = new Date().toISOString();

    const balAfter = db.transaction(() => {
      db.prepare(`
        INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
        VALUES (?, ?, 'agent_cash_out', ?, ?, ?, ?, 'KES', 'completed', ?, ?, ?, ?)
      `).run(txId, txRef, wdr.user_id, agentUserId, wdr.amount, wdr.fee, ctx.workflowId, JSON.stringify({ agentId: agent.id, withdrawalId: wdr.id }), now, now);

      const res = postDoubleEntry(txId, [
        { walletId: custWal.wallet_id, entryType: 'debit', amount: totalDebit, description: `Agent Cash-Out at ${agent.business_name} (${txRef})` },
        { walletId: agentFloat.wallet_id, entryType: 'credit', amount: wdr.amount, description: `Cash-Out float reimbursement (${txRef})` },
        { walletId: agentCommWal.id, entryType: 'credit', amount: agentCommission, description: `Agent Cash-Out commission (1% of ${wdr.amount})` },
        { walletId: SYSTEM_WALLETS.REVENUE, entryType: 'credit', amount: platformShare, description: `Platform Cash-Out fee share (${txRef})` },
      ]);

      db.prepare('UPDATE funding_wallets SET daily_withdrawn = daily_withdrawn + ? WHERE wallet_id = ?').run(wdr.amount, custWal.wallet_id);
      db.prepare('UPDATE agents SET total_commission_earned = total_commission_earned + ? WHERE id = ?').run(agentCommission, agent.id);
      db.prepare("UPDATE withdrawals SET status = 'completed', transaction_id = ?, agent_id = ? WHERE id = ?").run(txId, agent.id, wdr.id);
      db.prepare(`
        INSERT INTO fees (id, transaction_id, fee_type, total_fee, platform_revenue, agent_commission, created_at)
        VALUES (?, ?, 'withdrawal_agent', ?, ?, ?, ?)
      `).run(generateId('FEE'), txId, wdr.fee, platformShare, agentCommission, now);

      return res;
    })();

    const remainingBalance = balAfter[custWal.wallet_id];
    ctx.recordStep('cash_out_settled', `Paid KES ${wdr.amount} cash to ${customer.full_name}; earned KES ${agentCommission}`);

    kafkaBus.publish('agent.cash_out', { txId, txRef, agentId: agent.id, userId: wdr.user_id, amount: wdr.amount, fee: wdr.fee, agentCommission });
    kafkaBus.publish('withdrawal.completed', {
      txId,
      txRef,
      userId: wdr.user_id,
      amount: wdr.amount,
      fee: wdr.fee,
      method: 'agent',
      remainingBalance,
    });

    appendToExplorer({
      id: txId,
      txRef,
      category: 'agent_withdrawal',
      senderLabel: customer.full_name,
      receiverLabel: agent.business_name,
      senderId: wdr.user_id,
      receiverId: agentUserId,
      agentName: agent.business_name,
      amount: wdr.amount,
      fee: wdr.fee,
      status: 'completed',
      timestamp: now,
    });

    emitBalanceUpdate(wdr.user_id);
    emitBalanceUpdate(agentUserId);

    return { txId, txRef, amount: wdr.amount, fee: wdr.fee, agentCommission, customerName: customer.full_name };
  });
}

export async function adminTreasuryTransfer(
  adminUserId: string,
  params: { targetType: 'user' | 'agent' | 'user_via_agent'; targetIdentifier: string; amount: number; note?: string }
) {
  const admin = requireAdmin(adminUserId);
  const amt = roundKes(params.amount);
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('Treasury allocation must be greater than KES 0.');

  return executeTemporalWorkflow(adminUserId, `admin_treasury_${params.targetType}`, (ctx) => {
    if (getCirculatingFloat() + amt > FLOAT_CAP_KES) {
      throw new Error('Allocation exceeds KSH 1 Trillion system-wide virtual float cap.');
    }
    if (getTreasuryBalance() < amt) {
      throw new Error('Insufficient Treasury reserve.');
    }

    const target = resolveRecipient(params.targetIdentifier);
    const txId = generateId('TX');
    const txRef = `FL-TRS-${Date.now().toString().slice(-6)}`;
    const now = new Date().toISOString();

    if (params.targetType === 'agent') {
      const agent = db.prepare('SELECT id, business_name FROM agents WHERE user_id = ?').get(target.id) as
        | { id: string; business_name: string }
        | undefined;
      if (!agent) throw new Error('Target user is not a registered Agent.');
      const aWal = db.prepare('SELECT wallet_id FROM agent_float WHERE agent_id = ?').get(agent.id) as { wallet_id: string } | undefined;
      if (!aWal) throw new Error('Agent float wallet not found.');

      db.transaction(() => {
        db.prepare(`
          INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
          VALUES (?, ?, 'treasury_transfer', ?, ?, ?, 0, 'KES', 'completed', ?, ?, ?, ?)
        `).run(txId, txRef, admin.id, target.id, amt, ctx.workflowId, JSON.stringify({ targetType: 'agent', note: params.note || '' }), now, now);

        postDoubleEntry(txId, [
          { walletId: SYSTEM_WALLETS.TREASURY, entryType: 'debit', amount: amt, description: `Treasury float credit to ${agent.business_name} (${txRef})` },
          { walletId: aWal.wallet_id, entryType: 'credit', amount: amt, description: `Admin Treasury float allocation (${txRef})` },
        ]);

        db.prepare("UPDATE agents SET status = 'active' WHERE id = ? AND status = 'pending_float'").run(agent.id);
      })();

      kafkaBus.publish('agent.float.transfer', { txRef, agentId: agent.id, userId: target.id, amount: amt });
      appendToExplorer({
        id: txId,
        txRef,
        category: 'float_operation',
        senderLabel: 'FloatLink Central Treasury',
        receiverLabel: agent.business_name,
        senderId: admin.id,
        receiverId: target.id,
        agentName: agent.business_name,
        amount: amt,
        fee: 0,
        status: 'completed',
        timestamp: now,
      });
    } else {
      const fWal = db.prepare('SELECT wallet_id FROM funding_wallets WHERE user_id = ?').get(target.id) as { wallet_id: string } | undefined;
      if (!fWal) throw new Error('Target user funding wallet not found.');

      const balAfter = db.transaction(() => {
        db.prepare(`
          INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
          VALUES (?, ?, 'treasury_transfer', ?, ?, ?, 0, 'KES', 'completed', ?, ?, ?, ?)
        `).run(txId, txRef, admin.id, target.id, amt, ctx.workflowId, JSON.stringify({ targetType: params.targetType, note: params.note || '' }), now, now);

        return postDoubleEntry(txId, [
          { walletId: SYSTEM_WALLETS.TREASURY, entryType: 'debit', amount: amt, description: `Treasury liquidity transfer (${txRef})` },
          { walletId: fWal.wallet_id, entryType: 'credit', amount: amt, description: params.note || `Treasury allocation (${txRef})` },
        ]);
      })();

      kafkaBus.publish('deposit.completed', {
        txId,
        txRef,
        userId: target.id,
        amount: amt,
        source: params.targetType === 'user_via_agent' ? 'agent' : 'direct',
        agentName: 'FloatLink Treasury Desk',
        updatedBalance: balAfter[fWal.wallet_id],
      });

      appendToExplorer({
        id: txId,
        txRef,
        category: 'float_operation',
        senderLabel: params.targetType === 'user_via_agent' ? 'Agent Treasury Desk' : 'FloatLink Central Treasury',
        receiverLabel: target.full_name,
        senderId: admin.id,
        receiverId: target.id,
        amount: amt,
        fee: 0,
        status: 'completed',
        timestamp: now,
      });
    }

    emitBalanceUpdate(target.id);
    ctx.recordStep('treasury_settled', `Allocated KES ${amt.toLocaleString('en-KE')} to ${target.full_name}`);
    return { txId, txRef, amount: amt, recipient: target.full_name };
  });
}
