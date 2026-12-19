import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'floatlink.db');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export const FLOAT_CAP_KES = 1_000_000_000_000; // KSH 1 Trillion system-wide virtual liquidity cap
export const DAILY_TRANSFER_LIMIT_KES = 2_000_000;
export const DAILY_WITHDRAWAL_LIMIT_KES = 2_000_000;
export const AGENT_REG_FEE_KES = 5_000;
export const AGENT_MIN_FLOAT_KES = 50_000;
export const AGENT_FLOAT_DISCOUNT = 0.10; // 10% discount (pay 90%)
export const ANNUAL_INTEREST_RATE = 0.15; // 15% p.a.

export const SYSTEM_WALLETS = {
  TREASURY: 'WAL_SYS_TREASURY',
  CLEARING: 'WAL_SYS_CLEARING',
  REVENUE: 'WAL_SYS_REVENUE',
  COMMISSION_POOL: 'WAL_SYS_COMMISSION',
} as const;

export function roundKes(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function hashSecret(secret: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifySecret(secret: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(secret, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS system_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'agent', 'admin')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'pending')),
      password_hash TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      kyc_verified INTEGER NOT NULL DEFAULT 0,
      national_id TEXT,
      device_fingerprint TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wallets (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      wallet_type TEXT NOT NULL CHECK (wallet_type IN ('funding', 'interest', 'agent_float', 'agent_commission', 'system_treasury', 'system_clearing', 'system_revenue', 'system_commission')),
      currency TEXT NOT NULL DEFAULT 'KES',
      balance REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS funding_wallets (
      wallet_id TEXT PRIMARY KEY REFERENCES wallets(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      available_balance REAL NOT NULL DEFAULT 0 CHECK (available_balance >= 0),
      locked_balance REAL NOT NULL DEFAULT 0 CHECK (locked_balance >= 0),
      daily_transferred REAL NOT NULL DEFAULT 0,
      daily_withdrawn REAL NOT NULL DEFAULT 0,
      last_limit_reset TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS interest_wallets (
      wallet_id TEXT PRIMARY KEY REFERENCES wallets(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      principal_balance REAL NOT NULL DEFAULT 0 CHECK (principal_balance >= 0),
      accrued_interest REAL NOT NULL DEFAULT 0,
      annual_rate REAL NOT NULL DEFAULT 0.15,
      last_accrual_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      tx_ref TEXT NOT NULL UNIQUE,
      tx_type TEXT NOT NULL,
      initiator_user_id TEXT REFERENCES users(id),
      counterparty_user_id TEXT REFERENCES users(id),
      amount REAL NOT NULL CHECK (amount > 0),
      fee REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'KES',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'rolled_back')),
      workflow_id TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ledger_entries (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL REFERENCES transactions(id),
      wallet_id TEXT NOT NULL REFERENCES wallets(id),
      entry_type TEXT NOT NULL CHECK (entry_type IN ('debit', 'credit')),
      amount REAL NOT NULL CHECK (amount > 0),
      balance_after REAL NOT NULL,
      description TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transfers (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL UNIQUE REFERENCES transactions(id),
      sender_id TEXT NOT NULL REFERENCES users(id),
      recipient_id TEXT NOT NULL REFERENCES users(id),
      lookup_method TEXT NOT NULL,
      amount REAL NOT NULL,
      fee REAL NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduled_transfers (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL REFERENCES users(id),
      recipient_identifier TEXT NOT NULL,
      recipient_id TEXT NOT NULL REFERENCES users(id),
      amount REAL NOT NULL CHECK (amount > 0),
      cadence TEXT NOT NULL CHECK (cadence IN ('once', 'daily', 'weekly', 'monthly')),
      next_run_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'processing', 'completed', 'paused', 'failed', 'dlq')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_applications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      business_name TEXT NOT NULL,
      county TEXT NOT NULL,
      location_detail TEXT NOT NULL,
      national_id TEXT NOT NULL,
      registration_fee_paid REAL NOT NULL DEFAULT 5000,
      registration_tx_id TEXT REFERENCES transactions(id),
      status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'approved_awaiting_float', 'active', 'rejected')),
      reviewed_by TEXT REFERENCES users(id),
      review_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
      agent_code TEXT NOT NULL UNIQUE,
      business_name TEXT NOT NULL,
      county TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_float' CHECK (status IN ('pending_float', 'active', 'suspended')),
      commission_rate REAL NOT NULL DEFAULT 0.005,
      total_commission_earned REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_float (
      wallet_id TEXT PRIMARY KEY REFERENCES wallets(id),
      agent_id TEXT NOT NULL UNIQUE REFERENCES agents(id),
      float_balance REAL NOT NULL DEFAULT 0 CHECK (float_balance >= 0),
      commission_balance REAL NOT NULL DEFAULT 0 CHECK (commission_balance >= 0),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS float_purchases (
      id TEXT PRIMARY KEY,
      agent_id TEXT REFERENCES agents(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      float_amount REAL NOT NULL CHECK (float_amount >= 50000),
      discount_rate REAL NOT NULL DEFAULT 0.10,
      amount_paid REAL NOT NULL,
      payment_tx_id TEXT REFERENCES transactions(id),
      credit_tx_id TEXT REFERENCES transactions(id),
      status TEXT NOT NULL DEFAULT 'pending_admin_credit' CHECK (status IN ('pending_admin_credit', 'credited', 'rejected')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deposits (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL UNIQUE REFERENCES transactions(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      agent_id TEXT REFERENCES agents(id),
      source TEXT NOT NULL CHECK (source IN ('agent', 'direct')),
      amount REAL NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS withdrawals (
      id TEXT PRIMARY KEY,
      transaction_id TEXT REFERENCES transactions(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      agent_id TEXT REFERENCES agents(id),
      method TEXT NOT NULL CHECK (method IN ('agent', 'third_party')),
      amount REAL NOT NULL,
      fee REAL NOT NULL,
      otp_hash TEXT,
      otp_expires_at TEXT,
      status TEXT NOT NULL DEFAULT 'awaiting_otp' CHECK (status IN ('awaiting_otp', 'completed', 'expired', 'cancelled')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS interest_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      transaction_id TEXT REFERENCES transactions(id),
      principal_before REAL NOT NULL,
      days_accrued INTEGER NOT NULL DEFAULT 1,
      interest_amount REAL NOT NULL,
      principal_after REAL NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id),
      channel TEXT NOT NULL CHECK (channel IN ('email', 'sms', 'in_app')),
      kafka_topic TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('queued', 'sent', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 1,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      actor_user_id TEXT REFERENCES users(id),
      action TEXT NOT NULL,
      steps TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fraud_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id),
      rule_triggered TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
      details TEXT NOT NULL,
      amount REAL,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      device_fingerprint TEXT,
      ip_address TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fees (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL REFERENCES transactions(id),
      fee_type TEXT NOT NULL,
      total_fee REAL NOT NULL,
      platform_revenue REAL NOT NULL,
      agent_commission REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orbitdb_transactions (
      id TEXT PRIMARY KEY,
      tx_ref TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      sender_label TEXT NOT NULL,
      receiver_label TEXT NOT NULL,
      sender_id TEXT,
      receiver_id TEXT,
      agent_name TEXT,
      amount REAL NOT NULL,
      fee REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'KES',
      status TEXT NOT NULL,
      orbit_hash TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      search_tokens TEXT NOT NULL
    );
  `);

  seedInitialEcosystem();
}

function seedInitialEcosystem(): void {
  const existingTreasury = db.prepare('SELECT id FROM wallets WHERE id = ?').get(SYSTEM_WALLETS.TREASURY);
  if (existingTreasury) return;

  const now = new Date().toISOString();
  const seedTx = db.transaction(() => {
    // 1. System Ledger Accounts (KSH 1 Trillion Treasury Cap)
    db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, NULL, ?, 'KES', ?, 'active', ?)`)
      .run(SYSTEM_WALLETS.TREASURY, 'system_treasury', FLOAT_CAP_KES, now);
    db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, NULL, ?, 'KES', 0, 'active', ?)`)
      .run(SYSTEM_WALLETS.CLEARING, 'system_clearing', now);
    db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, NULL, ?, 'KES', 0, 'active', ?)`)
      .run(SYSTEM_WALLETS.REVENUE, 'system_revenue', now);
    db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, NULL, ?, 'KES', 0, 'active', ?)`)
      .run(SYSTEM_WALLETS.COMMISSION_POOL, 'system_commission', now);

    // 2. Seed Kenyan Ecosystem Participants (Non-login counterparty profiles; human users register or claim Admin)
    const users = [
      {
        id: 'USR_AMINA_001',
        name: 'Amina Wanjiku',
        email: 'amina.wanjiku@floatlink.ke',
        phone: '+254712345001',
        role: 'user',
        fundingBalance: 148500,
        interestBalance: 250000,
      },
      {
        id: 'USR_JOHN_AGT01',
        name: 'John Kamau',
        email: 'john.kamau@savannahfloat.ke',
        phone: '+254722900101',
        role: 'agent',
        fundingBalance: 42000,
        interestBalance: 85000,
      },
      {
        id: 'USR_DAVID_003',
        name: 'David Ochieng',
        email: 'david.ochieng@floatlink.ke',
        phone: '+254733456003',
        role: 'user',
        fundingBalance: 64200,
        interestBalance: 120000,
      },
    ];

    for (const u of users) {
      db.prepare(`
        INSERT INTO users (id, full_name, email, phone, role, status, password_hash, pin_hash, kyc_verified, national_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'active', 'SEED_COUNTERPARTY_LOCKED', 'SEED_COUNTERPARTY_LOCKED', 1, ?, ?, ?)
      `).run(u.id, u.name, u.email, u.phone, u.role, `KE-${u.id.slice(-4)}99`, now, now);

      const fWalId = `WAL_F_${u.id}`;
      const iWalId = `WAL_I_${u.id}`;
      db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, ?, 'funding', 'KES', ?, 'active', ?)`)
        .run(fWalId, u.id, u.fundingBalance, now);
      db.prepare(`INSERT INTO funding_wallets (wallet_id, user_id, available_balance, locked_balance, daily_transferred, daily_withdrawn, last_limit_reset, updated_at) VALUES (?, ?, ?, 0, 0, 0, ?, ?)`)
        .run(fWalId, u.id, u.fundingBalance, now.slice(0, 10), now);

      db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, ?, 'interest', 'KES', ?, 'active', ?)`)
        .run(iWalId, u.id, u.interestBalance, now);
      db.prepare(`INSERT INTO interest_wallets (wallet_id, user_id, principal_balance, accrued_interest, annual_rate, last_accrual_at, updated_at) VALUES (?, ?, ?, 1842.50, 0.15, ?, ?)`)
        .run(iWalId, u.id, u.interestBalance, now, now);
    }

    // Active Agent Profile for John Kamau (Savannah Float Hub - Westlands, Nairobi)
    const agentId = 'AGT_SAVANNAH_01';
    const agentFloatWalId = 'WAL_AF_JOHN_01';
    const agentCommWalId = 'WAL_AC_JOHN_01';
    db.prepare(`
      INSERT INTO agents (id, user_id, agent_code, business_name, county, status, commission_rate, total_commission_earned, created_at)
      VALUES (?, 'USR_JOHN_AGT01', 'FL-AGT-1001', 'Savannah Float Hub (Agent John)', 'Nairobi', 'active', 0.005, 14650, ?)
    `).run(agentId, now);

    db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, 'USR_JOHN_AGT01', 'agent_float', 'KES', 845000, 'active', ?)`)
      .run(agentFloatWalId, now);
    db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, 'USR_JOHN_AGT01', 'agent_commission', 'KES', 14650, 'active', ?)`)
      .run(agentCommWalId, now);
    db.prepare(`INSERT INTO agent_float (wallet_id, agent_id, float_balance, commission_balance, updated_at) VALUES (?, ?, 845000, 14650, ?)`)
      .run(agentFloatWalId, agentId, now);

    // Deduct seeded circulating liquidity from Treasury so accounting stays balanced
    const initialCirculating = 148500 + 250000 + 42000 + 85000 + 64200 + 120000 + 845000;
    db.prepare(`UPDATE wallets SET balance = balance - ? WHERE id = ?`).run(initialCirculating, SYSTEM_WALLETS.TREASURY);

    // Seed initial public ledger transactions + OrbitDB records so Explorer has real verified data on first load
    const genesisTxs = [
      {
        id: 'TX_GEN_001',
        ref: 'FL-2026-901241',
        type: 'agent_cash_in',
        cat: 'agent_deposit',
        init: 'USR_JOHN_AGT01',
        cp: 'USR_AMINA_001',
        sLabel: 'Savannah Float Hub (Agent John)',
        rLabel: 'Amina Wanjiku',
        agentName: 'Agent John',
        amount: 25000,
        fee: 0,
        offsetMin: 42,
      },
      {
        id: 'TX_GEN_002',
        ref: 'FL-2026-901242',
        type: 'p2p_transfer',
        cat: 'p2p_transfer',
        init: 'USR_AMINA_001',
        cp: 'USR_DAVID_003',
        sLabel: 'Amina Wanjiku',
        rLabel: 'David Ochieng',
        agentName: null,
        amount: 8500,
        fee: 10,
        offsetMin: 28,
      },
      {
        id: 'TX_GEN_003',
        ref: 'FL-2026-901243',
        type: 'agent_cash_out',
        cat: 'agent_withdrawal',
        init: 'USR_DAVID_003',
        cp: 'USR_JOHN_AGT01',
        sLabel: 'David Ochieng',
        rLabel: 'Savannah Float Hub (Agent John)',
        agentName: 'Agent John',
        amount: 18000,
        fee: 360,
        offsetMin: 14,
      },
      {
        id: 'TX_GEN_004',
        ref: 'FL-2026-901244',
        type: 'direct_deposit',
        cat: 'direct_deposit',
        init: 'USR_AMINA_001',
        cp: null,
        sLabel: 'M-Pesa Settlement Rail',
        rLabel: 'Amina Wanjiku',
        agentName: null,
        amount: 45000,
        fee: 0,
        offsetMin: 6,
      },
    ];

    let prevHash = '0000000000000000000000000000000000000000000000000000000000000000';
    for (const g of genesisTxs) {
      const ts = new Date(Date.now() - g.offsetMin * 60_000).toISOString();
      db.prepare(`
        INSERT INTO transactions (id, tx_ref, tx_type, initiator_user_id, counterparty_user_id, amount, fee, currency, status, workflow_id, metadata, created_at, completed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'KES', 'completed', ?, '{}', ?, ?)
      `).run(g.id, g.ref, g.type, g.init, g.cp, g.amount, g.fee, `WF_${g.id}`, ts, ts);

      const orbitHash = sha256(`${prevHash}|${g.ref}|${g.amount}|${ts}`);
      const tokens = `${g.ref} ${g.cat} ${g.sLabel} ${g.rLabel} ${g.agentName || ''} ${g.amount} kes completed`.toLowerCase();
      db.prepare(`
        INSERT INTO orbitdb_transactions (id, tx_ref, category, sender_label, receiver_label, sender_id, receiver_id, agent_name, amount, fee, currency, status, orbit_hash, prev_hash, timestamp, search_tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'KES', 'completed', ?, ?, ?, ?)
      `).run(g.id, g.ref, g.cat, g.sLabel, g.rLabel, g.init, g.cp, g.agentName, g.amount, g.fee, orbitHash, prevHash, ts, tokens);
      prevHash = orbitHash;
    }
  });

  seedTx();
}
