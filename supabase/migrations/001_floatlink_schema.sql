-- FloatLink Production Supabase (PostgreSQL + Auth + RLS) Schema & Migrations
-- Double-Entry Ledger, Wallet System, Agent Banking, 15% Daily Compound Interest,
-- Scheduled Transfers, Fraud Detection, Audit & Kafka Notification Logs

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Users
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY DEFAULT encode(gen_random_bytes(8), 'hex'),
  auth_uid UUID UNIQUE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'agent', 'admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'pending')),
  password_hash TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  kyc_verified BOOLEAN NOT NULL DEFAULT FALSE,
  national_id TEXT,
  device_fingerprint TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Master Wallets
CREATE TABLE IF NOT EXISTS wallets (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  wallet_type TEXT NOT NULL CHECK (wallet_type IN ('funding', 'interest', 'agent_float', 'agent_commission', 'system_treasury', 'system_clearing', 'system_revenue', 'system_commission')),
  currency TEXT NOT NULL DEFAULT 'KES',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Funding Wallets (Operational)
CREATE TABLE IF NOT EXISTS funding_wallets (
  wallet_id TEXT PRIMARY KEY REFERENCES wallets(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  available_balance NUMERIC(18, 2) NOT NULL DEFAULT 0.00 CHECK (available_balance >= 0),
  locked_balance NUMERIC(18, 2) NOT NULL DEFAULT 0.00 CHECK (locked_balance >= 0),
  daily_transferred NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  daily_withdrawn NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  last_limit_reset DATE NOT NULL DEFAULT CURRENT_DATE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Interest Wallets (15% Annual Daily Compound)
CREATE TABLE IF NOT EXISTS interest_wallets (
  wallet_id TEXT PRIMARY KEY REFERENCES wallets(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  principal_balance NUMERIC(18, 2) NOT NULL DEFAULT 0.00 CHECK (principal_balance >= 0),
  accrued_interest NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  annual_rate NUMERIC(6, 4) NOT NULL DEFAULT 0.1500,
  last_accrual_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Transactions (Master Financial Events)
CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  tx_ref TEXT NOT NULL UNIQUE,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('p2p_transfer', 'wallet_transfer', 'direct_deposit', 'agent_cash_in', 'agent_cash_out', 'third_party_withdrawal', 'agent_reg_fee', 'float_purchase', 'treasury_transfer', 'interest_accrual', 'scheduled_transfer')),
  initiator_user_id TEXT REFERENCES users(id),
  counterparty_user_id TEXT REFERENCES users(id),
  amount NUMERIC(18, 2) NOT NULL CHECK (amount > 0),
  fee NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  currency TEXT NOT NULL DEFAULT 'KES',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'rolled_back')),
  workflow_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

-- 6. Double-Entry Ledger Entries
CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('debit', 'credit')),
  amount NUMERIC(18, 2) NOT NULL CHECK (amount > 0),
  balance_after NUMERIC(18, 2) NOT NULL,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Transfers
CREATE TABLE IF NOT EXISTS transfers (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL UNIQUE REFERENCES transactions(id),
  sender_id TEXT NOT NULL REFERENCES users(id),
  recipient_id TEXT NOT NULL REFERENCES users(id),
  lookup_method TEXT NOT NULL CHECK (lookup_method IN ('phone', 'email', 'user_id', 'qr')),
  amount NUMERIC(18, 2) NOT NULL,
  fee NUMERIC(18, 2) NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT no_self_transfer CHECK (sender_id <> recipient_id)
);

-- 8. Scheduled Transfers (BullMQ)
CREATE TABLE IF NOT EXISTS scheduled_transfers (
  id TEXT PRIMARY KEY,
  sender_id TEXT NOT NULL REFERENCES users(id),
  recipient_identifier TEXT NOT NULL,
  recipient_id TEXT NOT NULL REFERENCES users(id),
  amount NUMERIC(18, 2) NOT NULL CHECK (amount > 0),
  cadence TEXT NOT NULL CHECK (cadence IN ('once', 'daily', 'weekly', 'monthly')),
  next_run_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'processing', 'completed', 'paused', 'failed', 'dlq')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Agent Applications
CREATE TABLE IF NOT EXISTS agent_applications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  business_name TEXT NOT NULL,
  county TEXT NOT NULL,
  location_detail TEXT NOT NULL,
  national_id TEXT NOT NULL,
  registration_fee_paid NUMERIC(18, 2) NOT NULL DEFAULT 5000.00,
  registration_tx_id TEXT REFERENCES transactions(id),
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'approved_awaiting_float', 'active', 'rejected')),
  reviewed_by TEXT REFERENCES users(id),
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. Agents
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  agent_code TEXT NOT NULL UNIQUE,
  business_name TEXT NOT NULL,
  county TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_float' CHECK (status IN ('pending_float', 'active', 'suspended')),
  commission_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.0050,
  total_commission_earned NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. Agent Float
CREATE TABLE IF NOT EXISTS agent_float (
  wallet_id TEXT PRIMARY KEY REFERENCES wallets(id),
  agent_id TEXT NOT NULL UNIQUE REFERENCES agents(id),
  float_balance NUMERIC(18, 2) NOT NULL DEFAULT 0.00 CHECK (float_balance >= 0),
  commission_balance NUMERIC(18, 2) NOT NULL DEFAULT 0.00 CHECK (commission_balance >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12. Float Purchases (10% Discount Economy)
CREATE TABLE IF NOT EXISTS float_purchases (
  id TEXT PRIMARY KEY,
  agent_id TEXT REFERENCES agents(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  float_amount NUMERIC(18, 2) NOT NULL CHECK (float_amount >= 50000),
  discount_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.1000,
  amount_paid NUMERIC(18, 2) NOT NULL,
  payment_tx_id TEXT REFERENCES transactions(id),
  credit_tx_id TEXT REFERENCES transactions(id),
  status TEXT NOT NULL DEFAULT 'pending_admin_credit' CHECK (status IN ('pending_admin_credit', 'credited', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. Deposits
CREATE TABLE IF NOT EXISTS deposits (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL UNIQUE REFERENCES transactions(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  agent_id TEXT REFERENCES agents(id),
  source TEXT NOT NULL CHECK (source IN ('agent', 'direct')),
  amount NUMERIC(18, 2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 14. Withdrawals
CREATE TABLE IF NOT EXISTS withdrawals (
  id TEXT PRIMARY KEY,
  transaction_id TEXT REFERENCES transactions(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  agent_id TEXT REFERENCES agents(id),
  method TEXT NOT NULL CHECK (method IN ('agent', 'third_party')),
  amount NUMERIC(18, 2) NOT NULL,
  fee NUMERIC(18, 2) NOT NULL,
  otp_hash TEXT,
  otp_expires_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'awaiting_otp' CHECK (status IN ('awaiting_otp', 'completed', 'expired', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 15. Interest Logs
CREATE TABLE IF NOT EXISTS interest_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  transaction_id TEXT REFERENCES transactions(id),
  principal_before NUMERIC(18, 2) NOT NULL,
  days_accrued INTEGER NOT NULL DEFAULT 1,
  interest_amount NUMERIC(18, 2) NOT NULL,
  principal_after NUMERIC(18, 2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 16. Notifications (Kafka Listener Output)
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms', 'in_app')),
  kafka_topic TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('queued', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 1,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 17. Audit Logs (Temporal Workflows)
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  actor_user_id TEXT REFERENCES users(id),
  action TEXT NOT NULL,
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 18. Fraud Logs
CREATE TABLE IF NOT EXISTS fraud_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  rule_triggered TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  details TEXT NOT NULL,
  amount NUMERIC(18, 2),
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 19. Sessions
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  device_fingerprint TEXT,
  ip_address TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 20. Fees
CREATE TABLE IF NOT EXISTS fees (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id),
  fee_type TEXT NOT NULL CHECK (fee_type IN ('transfer', 'withdrawal_agent', 'withdrawal_third_party', 'agent_registration')),
  total_fee NUMERIC(18, 2) NOT NULL,
  platform_revenue NUMERIC(18, 2) NOT NULL,
  agent_commission NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable Row Level Security (RLS)
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE funding_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE interest_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY users_self_read ON users FOR SELECT USING (auth.uid() = auth_uid);
CREATE POLICY funding_self_read ON funding_wallets FOR SELECT USING (user_id IN (SELECT id FROM users WHERE auth_uid = auth.uid()));
CREATE POLICY interest_self_read ON interest_wallets FOR SELECT USING (user_id IN (SELECT id FROM users WHERE auth_uid = auth.uid()));
CREATE POLICY tx_participant_read ON transactions FOR SELECT USING (
  initiator_user_id IN (SELECT id FROM users WHERE auth_uid = auth.uid())
  OR counterparty_user_id IN (SELECT id FROM users WHERE auth_uid = auth.uid())
);
CREATE POLICY notifications_self_read ON notifications FOR SELECT USING (
  user_id IN (SELECT id FROM users WHERE auth_uid = auth.uid())
);

-- Real-time Publication
ALTER PUBLICATION supabase_realtime ADD TABLE transactions;
ALTER PUBLICATION supabase_realtime ADD TABLE notifications;
ALTER PUBLICATION supabase_realtime ADD TABLE funding_wallets;
ALTER PUBLICATION supabase_realtime ADD TABLE interest_wallets;
