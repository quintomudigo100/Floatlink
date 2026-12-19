import express, { type NextFunction, type Request, type Response } from 'express';
import {
  DAILY_TRANSFER_LIMIT_KES,
  db,
  FLOAT_CAP_KES,
  roundKes,
  SYSTEM_WALLETS,
} from './db.ts';
import {
  adminCreditFloatPurchase,
  adminReviewAgentApplication,
  adminTreasuryTransfer,
  agentCashIn,
  agentCompleteCashOut,
  applyForAgent,
  purchaseAgentFloat,
  requestAgentCashOutOtp,
} from './services/agentService.ts';
import {
  authenticateUser,
  createUserAccount,
  getUserFromToken,
  hasClaimedAdmin,
  issueSession,
  revokeSession,
} from './services/authService.ts';
import { getExplorerAnalytics, getExplorerFeed, searchExplorer } from './services/explorerService.ts';
import { syncDailyLimitReset } from './services/fraudService.ts';
import { moveBetweenWallets, runInterestAccrualForUser } from './services/interestService.ts';
import { kafkaBus } from './services/kafkaBus.ts';
import { calculateP2PFee, getCirculatingFloat, getTreasuryBalance } from './services/ledgerService.ts';
import { cancelScheduledJob, scheduleTransferJob } from './services/schedulingService.ts';
import {
  emitBalanceUpdate,
  executeDirectDeposit,
  executeP2PTransfer,
  executeThirdPartyWithdrawal,
  resolveRecipient,
} from './services/transferService.ts';
import type { AuthUser } from './types.ts';

interface AuthenticatedRequest extends Request {
  authUser?: AuthUser;
  authToken?: string;
}

// Simple sliding-window rate limiter
const rateBuckets = new Map<string, number[]>();
function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.ip || 'unknown'}:${req.path}`;
    const now = Date.now();
    const entries = (rateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
    if (entries.length >= maxRequests) {
      res.status(429).json({ error: 'Rate limit exceeded. Please wait briefly before retrying.' });
      return;
    }
    entries.push(now);
    rateBuckets.set(key, entries);
    next();
  };
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const user = getUserFromToken(token);
  if (!user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (user.status === 'suspended') {
    res.status(403).json({ error: 'Account is suspended.' });
    return;
  }
  req.authUser = user;
  req.authToken = token;
  next();
}

function requireAdminMiddleware(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.authUser || req.authUser.role !== 'admin') {
    res.status(403).json({ error: 'Forbidden: Admin privileges required.' });
    return;
  }
  next();
}

export function createApiRouter() {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, floatCap: FLOAT_CAP_KES });
  });

  // --- AUTHENTICATION & ADMIN CLAIM ---
  router.get('/auth/bootstrap-status', (_req, res) => {
    res.json({ adminClaimed: hasClaimedAdmin() });
  });

  router.post('/auth/claim-admin', rateLimit(10, 60_000), (req, res) => {
    try {
      if (hasClaimedAdmin()) {
        res.status(403).json({ error: 'Treasury Admin account has already been claimed.' });
        return;
      }
      const { fullName, email, phone, password, pin, deviceFingerprint } = req.body || {};
      const user = createUserAccount({
        fullName: String(fullName || ''),
        email: String(email || ''),
        phone: String(phone || ''),
        password: String(password || ''),
        pin: String(pin || ''),
        role: 'admin',
        deviceFingerprint: deviceFingerprint ? String(deviceFingerprint) : undefined,
      });
      const token = issueSession(user.id, deviceFingerprint ? String(deviceFingerprint) : undefined, req.ip);
      res.status(201).json({ user, token });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to claim admin account.' });
    }
  });

  router.post('/auth/register', rateLimit(15, 60_000), (req, res) => {
    try {
      const { fullName, email, phone, password, pin, deviceFingerprint } = req.body || {};
      const user = createUserAccount({
        fullName: String(fullName || ''),
        email: String(email || ''),
        phone: String(phone || ''),
        password: String(password || ''),
        pin: String(pin || ''),
        role: 'user',
        deviceFingerprint: deviceFingerprint ? String(deviceFingerprint) : undefined,
      });
      const token = issueSession(user.id, deviceFingerprint ? String(deviceFingerprint) : undefined, req.ip);
      res.status(201).json({ user, token });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Registration failed.' });
    }
  });

  router.post('/auth/login', rateLimit(20, 60_000), (req, res) => {
    try {
      const { identifier, password, deviceFingerprint } = req.body || {};
      const result = authenticateUser(
        String(identifier || ''),
        String(password || ''),
        deviceFingerprint ? String(deviceFingerprint) : undefined,
        req.ip
      );
      res.json(result);
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Invalid credentials.' });
    }
  });

  router.post('/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    revokeSession(req.authToken);
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.authUser });
  });

  // --- PUBLIC EXPLORER & DIRECTORY ---
  router.get('/explorer/feed', (req, res) => {
    const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 60));
    res.json({ transactions: getExplorerFeed(limit) });
  });

  router.get('/explorer/search', (req, res) => {
    const q = String(req.query.q || '');
    const category = req.query.category ? String(req.query.category) : undefined;
    res.json(searchExplorer(q, category));
  });

  router.get('/explorer/analytics', (_req, res) => {
    res.json(getExplorerAnalytics());
  });

  router.get('/directory', (_req, res) => {
    const rows = db
      .prepare(`
        SELECT u.id, u.full_name, u.email, u.phone, u.role, a.business_name, a.agent_code, a.county, a.status AS agent_status
        FROM users u
        LEFT JOIN agents a ON a.user_id = u.id
        WHERE u.status = 'active'
        ORDER BY u.created_at ASC
      `)
      .all() as Array<{
      id: string;
      full_name: string;
      email: string;
      phone: string;
      role: string;
      business_name: string | null;
      agent_code: string | null;
      county: string | null;
      agent_status: string | null;
    }>;

    res.json({
      participants: rows.map((r) => ({
        id: r.id,
        fullName: r.full_name,
        email: r.email,
        phone: r.phone,
        role: r.role,
        agentBusinessName: r.business_name,
        agentCode: r.agent_code,
        county: r.county,
        agentStatus: r.agent_status,
      })),
    });
  });

  router.get('/fees/quote', (req, res) => {
    const amount = Number(req.query.amount || 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      res.json({ amount: 0, p2pFee: 0, agentWithdrawFee: 0, thirdPartyWithdrawFee: 0 });
      return;
    }
    res.json({
      amount,
      p2pFee: calculateP2PFee(amount),
      agentWithdrawFee: roundKes(amount * 0.02),
      thirdPartyWithdrawFee: roundKes(amount * 0.01),
    });
  });

  // --- USER WALLET & TRANSFERS ---
  router.get('/wallet/overview', requireAuth, (req: AuthenticatedRequest, res) => {
    const userId = req.authUser!.id;
    const limits = syncDailyLimitReset(userId);

    const fWal = db.prepare('SELECT * FROM funding_wallets WHERE user_id = ?').get(userId) as {
      wallet_id: string;
      available_balance: number;
      locked_balance: number;
    };
    const iWal = db.prepare('SELECT * FROM interest_wallets WHERE user_id = ?').get(userId) as {
      wallet_id: string;
      principal_balance: number;
      accrued_interest: number;
      annual_rate: number;
      last_accrual_at: string;
    };

    const agentRow = db
      .prepare(`
        SELECT a.*, af.float_balance, af.commission_balance
        FROM agents a
        LEFT JOIN agent_float af ON af.agent_id = a.id
        WHERE a.user_id = ?
      `)
      .get(userId) as
      | {
          id: string;
          agent_code: string;
          business_name: string;
          county: string;
          status: string;
          total_commission_earned: number;
          float_balance: number;
          commission_balance: number;
        }
      | undefined;

    const appRow = db
      .prepare('SELECT id, business_name, county, status, review_note, created_at FROM agent_applications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(userId) as
      | { id: string; business_name: string; county: string; status: string; review_note: string | null; created_at: string }
      | undefined;

    const txs = db
      .prepare(`
        SELECT t.*, u1.full_name AS initiator_name, u2.full_name AS counterparty_name
        FROM transactions t
        LEFT JOIN users u1 ON u1.id = t.initiator_user_id
        LEFT JOIN users u2 ON u2.id = t.counterparty_user_id
        WHERE t.initiator_user_id = ? OR t.counterparty_user_id = ?
        ORDER BY t.created_at DESC
        LIMIT 40
      `)
      .all(userId, userId);

    const ledgerEntries = db
      .prepare(`
        SELECT le.*, w.wallet_type
        FROM ledger_entries le
        JOIN wallets w ON w.id = le.wallet_id
        WHERE w.user_id = ?
        ORDER BY le.created_at DESC
        LIMIT 40
      `)
      .all(userId);

    const notifications = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30')
      .all(userId);

    const scheduledTransfers = db
      .prepare(`
        SELECT st.*, u.full_name AS recipient_name
        FROM scheduled_transfers st
        JOIN users u ON u.id = st.recipient_id
        WHERE st.sender_id = ?
        ORDER BY st.created_at DESC
        LIMIT 20
      `)
      .all(userId);

    const pendingWithdrawals = db
      .prepare("SELECT id, amount, fee, status, otp_expires_at, created_at FROM withdrawals WHERE user_id = ? AND status = 'awaiting_otp' ORDER BY created_at DESC")
      .all(userId);

    const floatPurchases = db
      .prepare('SELECT * FROM float_purchases WHERE user_id = ? ORDER BY created_at DESC LIMIT 10')
      .all(userId);

    res.json({
      user: req.authUser,
      overview: {
        fundingWalletId: fWal.wallet_id,
        interestWalletId: iWal.wallet_id,
        fundingBalance: fWal.available_balance,
        lockedBalance: fWal.locked_balance,
        interestBalance: iWal.principal_balance,
        accruedInterest: iWal.accrued_interest,
        annualRate: iWal.annual_rate,
        lastAccrualAt: iWal.last_accrual_at,
        dailyTransferred: limits.dailyTransferred,
        dailyWithdrawn: limits.dailyWithdrawn,
        dailyLimit: DAILY_TRANSFER_LIMIT_KES,
        agentProfile: agentRow
          ? {
              id: agentRow.id,
              agentCode: agentRow.agent_code,
              businessName: agentRow.business_name,
              county: agentRow.county,
              status: agentRow.status,
              floatBalance: agentRow.float_balance ?? 0,
              commissionBalance: agentRow.commission_balance ?? 0,
              totalCommissionEarned: agentRow.total_commission_earned,
            }
          : null,
        agentApplication: appRow
          ? {
              id: appRow.id,
              businessName: appRow.business_name,
              county: appRow.county,
              status: appRow.status,
              reviewNote: appRow.review_note,
              createdAt: appRow.created_at,
            }
          : null,
      },
      transactions: txs,
      ledgerEntries,
      notifications,
      scheduledTransfers,
      pendingWithdrawals,
      floatPurchases,
    });
  });

  router.post('/transfers/resolve', requireAuth, (req, res) => {
    try {
      const recipient = resolveRecipient(String(req.body?.identifier || ''));
      res.json({
        id: recipient.id,
        fullName: recipient.full_name,
        email: recipient.email,
        phone: recipient.phone,
        lookupMethod: recipient.lookupMethod,
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Recipient not found.' });
    }
  });

  router.post('/transfers/p2p', requireAuth, rateLimit(30, 60_000), async (req: AuthenticatedRequest, res) => {
    try {
      const { recipientIdentifier, amount, pin, note } = req.body || {};
      const wf = await executeP2PTransfer({
        senderId: req.authUser!.id,
        recipientIdentifier: String(recipientIdentifier || ''),
        amount: Number(amount),
        pin: String(pin || ''),
        note: note ? String(note) : undefined,
      });
      res.json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Transfer failed.' });
    }
  });

  router.post('/transfers/schedule', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const { recipientIdentifier, amount, cadence, runAt, pin, note } = req.body || {};
      const job = scheduleTransferJob({
        senderId: req.authUser!.id,
        recipientIdentifier: String(recipientIdentifier || ''),
        amount: Number(amount),
        cadence: (cadence || 'once') as 'once' | 'daily' | 'weekly' | 'monthly',
        runAt: runAt ? String(runAt) : undefined,
        pin: String(pin || ''),
        note: note ? String(note) : undefined,
      });
      res.status(201).json(job);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Scheduling failed.' });
    }
  });

  router.post('/transfers/schedule/:id/pause', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const result = cancelScheduledJob(req.authUser!.id, String(req.params.id));
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to pause schedule.' });
    }
  });

  router.post('/wallet/deposit', requireAuth, rateLimit(20, 60_000), async (req: AuthenticatedRequest, res) => {
    try {
      const { amount, rail } = req.body || {};
      const wf = await executeDirectDeposit({
        userId: req.authUser!.id,
        amount: Number(amount),
        rail: rail ? String(rail) : 'M-Pesa Express',
      });
      res.json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Deposit failed.' });
    }
  });

  router.post('/wallet/withdraw-third-party', requireAuth, rateLimit(20, 60_000), async (req: AuthenticatedRequest, res) => {
    try {
      const { amount, pin, destination } = req.body || {};
      const wf = await executeThirdPartyWithdrawal({
        userId: req.authUser!.id,
        amount: Number(amount),
        pin: String(pin || ''),
        destination: destination ? String(destination) : undefined,
      });
      res.json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Withdrawal failed.' });
    }
  });

  router.post('/wallet/internal-transfer', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { direction, amount, pin } = req.body || {};
      const wf = await moveBetweenWallets({
        userId: req.authUser!.id,
        direction: direction === 'interest_to_funding' ? 'interest_to_funding' : 'funding_to_interest',
        amount: Number(amount),
        pin: String(pin || ''),
      });
      emitBalanceUpdate(req.authUser!.id);
      res.json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Wallet transfer failed.' });
    }
  });

  router.post('/wallet/interest/accrue', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const days = Number(req.body?.days || 1);
      const wf = await runInterestAccrualForUser(req.authUser!.id, days);
      emitBalanceUpdate(req.authUser!.id);
      res.json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Interest accrual failed.' });
    }
  });

  router.post('/withdrawals/agent-otp', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { amount, pin } = req.body || {};
      const result = await requestAgentCashOutOtp(req.authUser!.id, {
        amount: Number(amount),
        pin: String(pin || ''),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to generate cash-out OTP.' });
    }
  });

  // --- AGENT ONBOARDING & OPERATIONS ---
  router.post('/agent/apply', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { businessName, county, locationDetail, nationalId, pin } = req.body || {};
      const wf = await applyForAgent(req.authUser!.id, {
        businessName: String(businessName || ''),
        county: String(county || ''),
        locationDetail: String(locationDetail || ''),
        nationalId: String(nationalId || ''),
        pin: String(pin || ''),
      });
      res.status(201).json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Agent application failed.' });
    }
  });

  router.post('/agent/purchase-float', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { floatAmount, pin } = req.body || {};
      const wf = await purchaseAgentFloat(req.authUser!.id, Number(floatAmount), String(pin || ''));
      res.status(201).json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Float purchase failed.' });
    }
  });

  router.post('/agent/cash-in', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { targetIdentifier, amount, pin } = req.body || {};
      const wf = await agentCashIn(req.authUser!.id, {
        targetIdentifier: String(targetIdentifier || ''),
        amount: Number(amount),
        pin: String(pin || ''),
      });
      res.json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Agent cash-in failed.' });
    }
  });

  router.post('/agent/cash-out', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { withdrawalId, otpCode, pin } = req.body || {};
      const wf = await agentCompleteCashOut(req.authUser!.id, {
        withdrawalId: String(withdrawalId || ''),
        otpCode: String(otpCode || ''),
        pin: String(pin || ''),
      });
      res.json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Agent cash-out failed.' });
    }
  });

  // --- ADMIN TREASURY & GOVERNANCE (ADMIN ONLY) ---
  router.get('/admin/overview', requireAuth, requireAdminMiddleware, (_req, res) => {
    const treasuryBalance = getTreasuryBalance();
    const circulatingFloat = getCirculatingFloat();
    const revenueRow = db.prepare('SELECT balance FROM wallets WHERE id = ?').get(SYSTEM_WALLETS.REVENUE) as { balance: number };
    const commPoolRow = db.prepare('SELECT balance FROM wallets WHERE id = ?').get(SYSTEM_WALLETS.COMMISSION_POOL) as { balance: number };

    const users = db
      .prepare(`
        SELECT u.id, u.full_name, u.email, u.phone, u.role, u.status, u.kyc_verified, u.created_at,
               fw.available_balance AS funding_balance, iw.principal_balance AS interest_balance
        FROM users u
        LEFT JOIN funding_wallets fw ON fw.user_id = u.id
        LEFT JOIN interest_wallets iw ON iw.user_id = u.id
        ORDER BY u.created_at DESC
      `)
      .all();

    const agents = db
      .prepare(`
        SELECT a.*, u.full_name, u.phone, u.email, af.float_balance, af.commission_balance
        FROM agents a
        JOIN users u ON u.id = a.user_id
        LEFT JOIN agent_float af ON af.agent_id = a.id
        ORDER BY a.created_at DESC
      `)
      .all();

    const applications = db
      .prepare(`
        SELECT aa.*, u.full_name, u.phone, u.email
        FROM agent_applications aa
        JOIN users u ON u.id = aa.user_id
        ORDER BY aa.created_at DESC
      `)
      .all();

    const floatPurchases = db
      .prepare(`
        SELECT fp.*, u.full_name, a.business_name, a.agent_code
        FROM float_purchases fp
        JOIN users u ON u.id = fp.user_id
        LEFT JOIN agents a ON a.id = fp.agent_id
        ORDER BY fp.created_at DESC
      `)
      .all();

    const fraudLogs = db
      .prepare(`
        SELECT fl.*, u.full_name, u.email
        FROM fraud_logs fl
        LEFT JOIN users u ON u.id = fl.user_id
        ORDER BY fl.created_at DESC
        LIMIT 50
      `)
      .all();

    const auditLogs = db
      .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 30')
      .all();

    const feeBreakdown = db
      .prepare(`
        SELECT fee_type, COUNT(*) AS count, COALESCE(SUM(total_fee), 0) AS total_fee,
               COALESCE(SUM(platform_revenue), 0) AS platform_revenue, COALESCE(SUM(agent_commission), 0) AS agent_commission
        FROM fees
        GROUP BY fee_type
      `)
      .all();

    res.json({
      treasury: {
        floatCap: FLOAT_CAP_KES,
        treasuryRemaining: treasuryBalance,
        circulatingFloat,
        platformRevenue: revenueRow?.balance ?? 0,
        commissionPool: commPoolRow?.balance ?? 0,
      },
      users,
      agents,
      applications,
      floatPurchases,
      fraudLogs,
      auditLogs,
      feeBreakdown,
      recentKafkaEvents: kafkaBus.getRecentEvents(40),
    });
  });

  router.post('/admin/agents/applications/:id/review', requireAuth, requireAdminMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const { decision, note } = req.body || {};
      const wf = await adminReviewAgentApplication(
        req.authUser!.id,
        String(req.params.id),
        decision === 'reject' ? 'reject' : 'approve',
        note ? String(note) : undefined
      );
      res.json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Review failed.' });
    }
  });

  router.post('/admin/float-purchases/:id/credit', requireAuth, requireAdminMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const wf = await adminCreditFloatPurchase(req.authUser!.id, String(req.params.id));
      res.json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Float credit failed.' });
    }
  });

  router.post('/admin/treasury/transfer', requireAuth, requireAdminMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const { targetType, targetIdentifier, amount, note } = req.body || {};
      const wf = await adminTreasuryTransfer(req.authUser!.id, {
        targetType: (targetType || 'user') as 'user' | 'agent' | 'user_via_agent',
        targetIdentifier: String(targetIdentifier || ''),
        amount: Number(amount),
        note: note ? String(note) : undefined,
      });
      res.json(wf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Treasury transfer failed.' });
    }
  });

  router.post('/admin/users/:id/status', requireAuth, requireAdminMiddleware, (req: AuthenticatedRequest, res) => {
    const targetId = String(req.params.id);
    const status = req.body?.status === 'suspended' ? 'suspended' : 'active';
    if (targetId === req.authUser!.id) {
      res.status(400).json({ error: 'Cannot suspend your own admin account.' });
      return;
    }
    db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?').run(status, new Date().toISOString(), targetId);
    res.json({ id: targetId, status });
  });

  router.post('/admin/fraud/:id/resolve', requireAuth, requireAdminMiddleware, (req, res) => {
    db.prepare('UPDATE fraud_logs SET resolved = 1 WHERE id = ?').run(String(req.params.id));
    res.json({ id: req.params.id, resolved: true });
  });

  return router;
}
