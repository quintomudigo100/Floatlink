import { db, generateId, roundKes, SYSTEM_WALLETS } from '../db.ts';

export interface LedgerLeg {
  walletId: string;
  entryType: 'debit' | 'credit';
  amount: number;
  description: string;
}

interface WalletRow {
  id: string;
  user_id: string | null;
  wallet_type: string;
  balance: number;
  status: string;
}

const ALLOW_NEGATIVE_WALLETS = new Set<string>([SYSTEM_WALLETS.CLEARING]);

export function calculateP2PFee(amount: number): number {
  if (amount <= 0) throw new Error('Amount must be greater than zero');
  if (amount <= 100) return 0.1;
  if (amount <= 1_000) return 1;
  if (amount <= 10_000) return 10;
  if (amount <= 100_000) return 100;
  if (amount <= 1_000_000) return 1_000;
  return 2_000; // Above 1M up to 2M daily cap
}

/**
 * Core Double-Entry Ledger Engine.
 * NEVER modify wallet balances outside this function.
 * Enforces balanced SUM(debits) === SUM(credits) inside an atomic SQLite transaction.
 */
export function postDoubleEntry(transactionId: string, legs: LedgerLeg[]): Record<string, number> {
  if (legs.length < 2) {
    throw new Error('Double-entry ledger requires at least 2 legs (debit + credit).');
  }

  let totalDebit = 0;
  let totalCredit = 0;

  for (const leg of legs) {
    const amt = roundKes(leg.amount);
    if (amt <= 0) {
      throw new Error(`Invalid ledger leg amount: ${leg.amount}`);
    }
    if (leg.entryType === 'debit') totalDebit = roundKes(totalDebit + amt);
    else totalCredit = roundKes(totalCredit + amt);
  }

  if (Math.abs(totalDebit - totalCredit) > 0.01) {
    throw new Error(`Unbalanced ledger entry: debits (${totalDebit}) !== credits (${totalCredit})`);
  }

  const now = new Date().toISOString();
  const balancesAfter: Record<string, number> = {};

  const getWallet = db.prepare('SELECT id, user_id, wallet_type, balance, status FROM wallets WHERE id = ?');
  const updateMasterWallet = db.prepare('UPDATE wallets SET balance = ? WHERE id = ?');
  const updateFundingWallet = db.prepare('UPDATE funding_wallets SET available_balance = ?, updated_at = ? WHERE wallet_id = ?');
  const updateInterestWallet = db.prepare('UPDATE interest_wallets SET principal_balance = ?, updated_at = ? WHERE wallet_id = ?');
  const updateAgentFloat = db.prepare('UPDATE agent_float SET float_balance = ?, updated_at = ? WHERE wallet_id = ?');
  const updateAgentCommission = db.prepare('UPDATE agent_float SET commission_balance = ?, updated_at = ? WHERE agent_id = (SELECT id FROM agents WHERE user_id = ?)');
  const insertEntry = db.prepare(`
    INSERT INTO ledger_entries (id, transaction_id, wallet_id, entry_type, amount, balance_after, description, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const leg of legs) {
    const amt = roundKes(leg.amount);
    const wallet = getWallet.get(leg.walletId) as WalletRow | undefined;
    if (!wallet) {
      throw new Error(`Ledger wallet not found: ${leg.walletId}`);
    }
    if (wallet.status !== 'active') {
      throw new Error(`Wallet ${leg.walletId} is ${wallet.status}`);
    }

    const currentBal = balancesAfter[leg.walletId] !== undefined ? balancesAfter[leg.walletId] : wallet.balance;
    const isContraLiability = wallet.wallet_type === 'system_clearing';
    // Standard asset/liability polarity for FloatLink user/agent/treasury wallets:
    // Credit increases wallet balance, Debit decreases wallet balance (except clearing contra).
    const delta = isContraLiability
      ? (leg.entryType === 'credit' ? amt : -amt)
      : (leg.entryType === 'credit' ? amt : -amt);

    const nextBal = roundKes(currentBal + delta);

    if (nextBal < 0 && !ALLOW_NEGATIVE_WALLETS.has(leg.walletId)) {
      throw new Error(`Insufficient balance in wallet ${leg.walletId} (needed ${amt}, available ${currentBal})`);
    }

    updateMasterWallet.run(nextBal, leg.walletId);

    if (wallet.wallet_type === 'funding') {
      updateFundingWallet.run(nextBal, now, leg.walletId);
    } else if (wallet.wallet_type === 'interest') {
      updateInterestWallet.run(nextBal, now, leg.walletId);
    } else if (wallet.wallet_type === 'agent_float') {
      updateAgentFloat.run(nextBal, now, leg.walletId);
    } else if (wallet.wallet_type === 'agent_commission' && wallet.user_id) {
      updateAgentCommission.run(nextBal, now, wallet.user_id);
    }

    balancesAfter[leg.walletId] = nextBal;

    insertEntry.run(
      generateId('LDG'),
      transactionId,
      leg.walletId,
      leg.entryType,
      amt,
      nextBal,
      leg.description,
      now
    );
  }

  return balancesAfter;
}

export function getCirculatingFloat(): number {
  const row = db.prepare(`
    SELECT COALESCE(SUM(balance), 0) AS total
    FROM wallets
    WHERE wallet_type IN ('funding', 'interest', 'agent_float', 'agent_commission')
  `).get() as { total: number };
  return roundKes(row.total);
}

export function getTreasuryBalance(): number {
  const row = db.prepare('SELECT balance FROM wallets WHERE id = ?').get(SYSTEM_WALLETS.TREASURY) as { balance: number } | undefined;
  return row ? roundKes(row.balance) : 0;
}
