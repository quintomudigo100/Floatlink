import type { Server as SocketIOServer } from 'socket.io';
import { db, sha256 } from '../db.ts';
import type { PublicExplorerTransaction } from '../types.ts';

interface OrbitRow {
  id: string;
  tx_ref: string;
  category: PublicExplorerTransaction['category'];
  sender_label: string;
  receiver_label: string;
  sender_id: string | null;
  receiver_id: string | null;
  agent_name: string | null;
  amount: number;
  fee: number;
  currency: string;
  status: PublicExplorerTransaction['status'];
  orbit_hash: string;
  prev_hash: string;
  timestamp: string;
  search_tokens: string;
}

// In-memory Redis-style fast cache & search index synced with OrbitDB log
const redisCache: PublicExplorerTransaction[] = [];
let cacheLoaded = false;
let ioInstance: SocketIOServer | null = null;

export function bindExplorerSocket(io: SocketIOServer): void {
  ioInstance = io;
}

function rowToExplorerTx(r: OrbitRow): PublicExplorerTransaction {
  return {
    id: r.id,
    txRef: r.tx_ref,
    category: r.category,
    senderLabel: r.sender_label,
    receiverLabel: r.receiver_label,
    senderId: r.sender_id,
    receiverId: r.receiver_id,
    agentName: r.agent_name,
    amount: r.amount,
    fee: r.fee,
    currency: r.currency,
    status: r.status,
    orbitHash: r.orbit_hash,
    prevHash: r.prev_hash,
    timestamp: r.timestamp,
    searchTokens: r.search_tokens,
  };
}

export function ensureExplorerIndexLoaded(): void {
  if (cacheLoaded) return;
  const rows = db.prepare('SELECT * FROM orbitdb_transactions ORDER BY timestamp DESC LIMIT 500').all() as OrbitRow[];
  redisCache.splice(0, redisCache.length, ...rows.map(rowToExplorerTx));
  cacheLoaded = true;
}

export function appendToExplorer(params: {
  id: string;
  txRef: string;
  category: PublicExplorerTransaction['category'];
  senderLabel: string;
  receiverLabel: string;
  senderId?: string | null;
  receiverId?: string | null;
  agentName?: string | null;
  amount: number;
  fee: number;
  status: PublicExplorerTransaction['status'];
  timestamp?: string;
}): PublicExplorerTransaction {
  ensureExplorerIndexLoaded();
  const ts = params.timestamp || new Date().toISOString();
  const latest = db.prepare('SELECT orbit_hash FROM orbitdb_transactions ORDER BY timestamp DESC LIMIT 1').get() as { orbit_hash: string } | undefined;
  const prevHash = latest?.orbit_hash || '0000000000000000000000000000000000000000000000000000000000000000';
  const orbitHash = sha256(`${prevHash}|${params.txRef}|${params.amount}|${ts}`);
  const tokens = [
    params.txRef,
    params.category,
    params.senderLabel,
    params.receiverLabel,
    params.senderId || '',
    params.receiverId || '',
    params.agentName || '',
    params.amount.toString(),
    params.status,
    'kes',
  ]
    .join(' ')
    .toLowerCase();

  db.prepare(`
    INSERT INTO orbitdb_transactions (id, tx_ref, category, sender_label, receiver_label, sender_id, receiver_id, agent_name, amount, fee, currency, status, orbit_hash, prev_hash, timestamp, search_tokens)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'KES', ?, ?, ?, ?, ?)
  `).run(
    params.id,
    params.txRef,
    params.category,
    params.senderLabel,
    params.receiverLabel,
    params.senderId || null,
    params.receiverId || null,
    params.agentName || null,
    params.amount,
    params.fee,
    params.status,
    orbitHash,
    prevHash,
    ts,
    tokens
  );

  const record: PublicExplorerTransaction = {
    id: params.id,
    txRef: params.txRef,
    category: params.category,
    senderLabel: params.senderLabel,
    receiverLabel: params.receiverLabel,
    senderId: params.senderId || null,
    receiverId: params.receiverId || null,
    agentName: params.agentName || null,
    amount: params.amount,
    fee: params.fee,
    currency: 'KES',
    status: params.status,
    orbitHash,
    prevHash,
    timestamp: ts,
    searchTokens: tokens,
  };

  redisCache.unshift(record);
  if (redisCache.length > 500) redisCache.pop();

  if (ioInstance) {
    ioInstance.emit('explorer:transaction', record);
  }

  return record;
}

export function getExplorerFeed(limit = 50): PublicExplorerTransaction[] {
  ensureExplorerIndexLoaded();
  return redisCache.slice(0, limit);
}

/**
 * Combined Redis Fast Key Search + Qdrant-style Natural Language Semantic Query Parser
 * Handles natural queries like:
 * - "Show withdrawals above KES 10,000"
 * - "Find transfers from Agent John"
 * - "deposits under 50000"
 * - TXID, sender, receiver, exact amounts
 */
export function searchExplorer(query: string, category?: string): {
  results: PublicExplorerTransaction[];
  interpretedFilters: string[];
} {
  ensureExplorerIndexLoaded();
  const q = query.trim().toLowerCase();
  const interpretedFilters: string[] = [];

  let items = [...redisCache];
  if (category && category !== 'all') {
    items = items.filter((t) => t.category === category);
    interpretedFilters.push(`Category: ${category}`);
  }

  if (!q) {
    return { results: items.slice(0, 100), interpretedFilters };
  }

  // Semantic Intent Extraction (Qdrant-style natural language parsing)
  const wantWithdrawal = /\b(withdraw|withdrawal|withdrawals|cash[- ]?out)\b/.test(q);
  const wantDeposit = /\b(deposit|deposits|cash[- ]?in)\b/.test(q);
  const wantTransfer = /\b(transfer|transfers|p2p|sent|send)\b/.test(q);
  const wantFailed = /\b(fail|failed|rolled_back|error)\b/.test(q);

  if (wantWithdrawal) {
    items = items.filter((t) => t.category === 'agent_withdrawal' || t.category === 'third_party_withdrawal');
    interpretedFilters.push('Intent: Withdrawals');
  } else if (wantDeposit) {
    items = items.filter((t) => t.category === 'agent_deposit' || t.category === 'direct_deposit');
    interpretedFilters.push('Intent: Deposits');
  } else if (wantTransfer) {
    items = items.filter((t) => t.category === 'p2p_transfer');
    interpretedFilters.push('Intent: P2P Transfers');
  }

  if (wantFailed) {
    items = items.filter((t) => t.status === 'failed' || t.status === 'rolled_back');
    interpretedFilters.push('Status: Failed / Rolled Back');
  }

  const aboveMatch = q.match(/(?:above|over|greater than|more than|>|>=)\s*(?:kes|ksh)?\s*([\d,]+(?:\.\d+)?)/i);
  if (aboveMatch) {
    const threshold = Number(aboveMatch[1].replace(/,/g, ''));
    if (!Number.isNaN(threshold)) {
      items = items.filter((t) => t.amount >= threshold);
      interpretedFilters.push(`Amount >= KES ${threshold.toLocaleString('en-KE')}`);
    }
  }

  const belowMatch = q.match(/(?:below|under|less than|<|<=)\s*(?:kes|ksh)?\s*([\d,]+(?:\.\d+)?)/i);
  if (belowMatch) {
    const threshold = Number(belowMatch[1].replace(/,/g, ''));
    if (!Number.isNaN(threshold)) {
      items = items.filter((t) => t.amount <= threshold);
      interpretedFilters.push(`Amount <= KES ${threshold.toLocaleString('en-KE')}`);
    }
  }

  // Extract remaining entity keywords (strip stopwords/operators)
  const cleanedTerms = q
    .replace(/\b(show|find|list|get|me|all|with|above|over|below|under|greater|less|than|from|to|by|kes|ksh|withdraw|withdrawal|withdrawals|deposit|deposits|transfer|transfers|transactions|failed|completed)\b/g, ' ')
    .replace(/[\d,]+/g, (m) => (aboveMatch || belowMatch ? ' ' : m))
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  if (cleanedTerms.length > 0) {
    items = items.filter((t) => cleanedTerms.every((term) => t.searchTokens.includes(term)));
    interpretedFilters.push(`Keywords: ${cleanedTerms.join(', ')}`);
  }

  return {
    results: items.slice(0, 100),
    interpretedFilters,
  };
}

export function getExplorerAnalytics() {
  ensureExplorerIndexLoaded();
  const totalTxCount = db.prepare('SELECT COUNT(*) as c FROM orbitdb_transactions').get() as { c: number };
  const sums = db.prepare(`
    SELECT
      COALESCE(SUM(amount), 0) AS totalVolume,
      COALESCE(SUM(CASE WHEN category IN ('agent_deposit', 'direct_deposit') THEN amount ELSE 0 END), 0) AS depositVolume,
      COALESCE(SUM(CASE WHEN category IN ('agent_withdrawal', 'third_party_withdrawal') THEN amount ELSE 0 END), 0) AS withdrawalVolume,
      COALESCE(SUM(CASE WHEN category = 'p2p_transfer' THEN amount ELSE 0 END), 0) AS transferVolume,
      COALESCE(SUM(fee), 0) AS totalFees
    FROM orbitdb_transactions
    WHERE status = 'completed'
  `).get() as {
    totalVolume: number;
    depositVolume: number;
    withdrawalVolume: number;
    transferVolume: number;
    totalFees: number;
  };

  const recentMinuteCount = redisCache.filter(
    (t) => Date.now() - new Date(t.timestamp).getTime() <= 60_000
  ).length;

  return {
    totalTransactions: totalTxCount.c,
    totalVolume: sums.totalVolume,
    depositVolume: sums.depositVolume,
    withdrawalVolume: sums.withdrawalVolume,
    transferVolume: sums.transferVolume,
    totalFees: sums.totalFees,
    currentTps: Number((recentMinuteCount / 60).toFixed(2)),
    byCategory: [
      { category: 'P2P Transfers', volume: sums.transferVolume },
      { category: 'Deposits', volume: sums.depositVolume },
      { category: 'Withdrawals', volume: sums.withdrawalVolume },
    ],
  };
}
