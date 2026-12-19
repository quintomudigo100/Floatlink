import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, Radio, BarChart3, ArrowUpRight, Shield } from 'lucide-react';
import { apiRequest, formatKes, formatShortTime } from '../lib/api.ts';
import { getSocket } from '../lib/socket.ts';
import { useAuthStore } from '../store/useAuthStore.ts';

interface ExplorerTx {
  id: string;
  txRef: string;
  category: string;
  senderLabel: string;
  receiverLabel: string;
  agentName?: string | null;
  amount: number;
  fee: number;
  status: string;
  orbitHash: string;
  timestamp: string;
}

interface AnalyticsData {
  totalTransactions: number;
  totalVolume: number;
  depositVolume: number;
  withdrawalVolume: number;
  transferVolume: number;
  totalFees: number;
  currentTps: number;
  byCategory: Array<{ category: string; volume: number }>;
}

type ExplorerTab = 'feed' | 'search' | 'analytics';

const CATEGORY_LABELS: Record<string, string> = {
  p2p_transfer: 'P2P Transfer',
  agent_deposit: 'Agent Deposit',
  agent_withdrawal: 'Agent Withdrawal',
  direct_deposit: 'Direct Deposit',
  third_party_withdrawal: '3P Withdrawal',
  float_operation: 'Float / Yield',
};

const QUICK_SEMANTIC_QUERIES = [
  'Show withdrawals above KES 10,000',
  'Find transfers from Agent John',
  'deposits above 20000',
  'p2p transfers',
];

export const ExplorerWorkspace: React.FC = () => {
  const [subTab, setSubTab] = useState<ExplorerTab>('feed');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const socketConnected = useAuthStore((s) => s.socketConnected);
  const queryClient = useQueryClient();

  const feedQuery = useQuery({
    queryKey: ['explorer-feed'],
    queryFn: () => apiRequest<{ transactions: ExplorerTx[] }>('/api/explorer/feed?limit=80'),
  });

  const searchResult = useQuery({
    queryKey: ['explorer-search', searchQuery, categoryFilter],
    queryFn: () =>
      apiRequest<{ results: ExplorerTx[]; interpretedFilters: string[] }>(
        `/api/explorer/search?q=${encodeURIComponent(searchQuery)}&category=${encodeURIComponent(categoryFilter)}`
      ),
    enabled: subTab === 'search',
  });

  const analyticsQuery = useQuery({
    queryKey: ['explorer-analytics'],
    queryFn: () => apiRequest<AnalyticsData>('/api/explorer/analytics'),
  });

  useEffect(() => {
    const socket = getSocket();
    const onNewTx = (tx: ExplorerTx) => {
      queryClient.setQueryData<{ transactions: ExplorerTx[] }>(['explorer-feed'], (old) => {
        const list = old?.transactions || [];
        if (list.some((item) => item.id === tx.id)) return old;
        return { transactions: [tx, ...list].slice(0, 80) };
      });
      void queryClient.invalidateQueries({ queryKey: ['explorer-analytics'] });
      if (subTab === 'search') {
        void queryClient.invalidateQueries({ queryKey: ['explorer-search'] });
      }
    };

    socket.on('explorer:transaction', onNewTx);
    return () => {
      socket.off('explorer:transaction', onNewTx);
    };
  }, [queryClient, subTab]);

  const analytics = analyticsQuery.data;
  const feedRows = feedQuery.data?.transactions || [];
  const searchRows = searchResult.data?.results || [];
  const maxCategoryVol = Math.max(1, ...(analytics?.byCategory.map((c) => c.volume) || [1]));

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-teal-700">Public OrbitDB Ledger · Socket.IO Real-Time Stream</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">FloatLink Transaction Explorer</h1>
          <p className="mt-1 text-sm text-slate-600">
            Transparent real-time public ledger across P2P transfers, agent cash-in deposits, and cash-out withdrawals.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setSubTab('feed')}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              subTab === 'feed' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            Live Feed
          </button>
          <button
            type="button"
            onClick={() => setSubTab('search')}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              subTab === 'search' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            Search & Semantic
          </button>
          <button
            type="button"
            onClick={() => setSubTab('analytics')}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              subTab === 'analytics' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            Analytics
          </button>
        </div>
      </div>

      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Settled Volume</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {analytics ? formatKes(analytics.totalVolume, 0) : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {analytics ? `${analytics.totalTransactions} public transactions` : 'Loading...'}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Deposit Volume</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {analytics ? formatKes(analytics.depositVolume, 0) : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">Agent Cash-In · Direct Rails</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Withdrawal Volume</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {analytics ? formatKes(analytics.withdrawalVolume, 0) : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">Agent 2% · Third-Party 1%</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between">
            <p className="text-xs text-slate-500">Stream Throughput</p>
            {socketConnected && <span className="h-2 w-2 rounded-full bg-emerald-600" title="Socket.IO Connected" />}
          </div>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {analytics ? `${analytics.currentTps.toFixed(2)} TPS` : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {socketConnected ? 'Live Socket.IO Stream Connected' : 'Reconnecting stream...'}
          </p>
        </div>
      </div>

      {subTab === 'feed' && (
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Real-Time Public Ledger Feed</h2>
              <p className="text-xs text-slate-500">
                Updates automatically as Temporal workflows settle Kafka events into OrbitDB.
              </p>
            </div>
            <span className="font-mono text-xs text-slate-500 tabular-nums">{feedRows.length} latest records</span>
          </div>
          <ExplorerTable rows={feedRows} loading={feedQuery.isLoading} />
        </div>
      )}

      {subTab === 'search' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-col gap-3 md:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder='Search TXID, sender, receiver, or natural query e.g. "Show withdrawals above KES 10,000"'
                  className="w-full rounded-lg border border-slate-300 py-2.5 pl-9 pr-4 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-800 focus:border-teal-700 focus:outline-none"
              >
                <option value="all">All Categories</option>
                <option value="p2p_transfer">P2P Transfers</option>
                <option value="agent_deposit">Agent Deposits</option>
                <option value="agent_withdrawal">Agent Withdrawals</option>
                <option value="direct_deposit">Direct Deposits</option>
                <option value="third_party_withdrawal">Third-Party Withdrawals</option>
                <option value="float_operation">Float Operations</option>
              </select>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-500">Semantic examples:</span>
              {QUICK_SEMANTIC_QUERIES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => setSearchQuery(example)}
                  className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800"
                >
                  {example}
                </button>
              ))}
            </div>

            {searchResult.data?.interpretedFilters && searchResult.data.interpretedFilters.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs text-teal-800">
                <span className="font-medium">Parsed query filters:</span>
                <span>{searchResult.data.interpretedFilters.join(' · ')}</span>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <span className="text-sm font-semibold text-slate-900">Search Results</span>
              <span className="font-mono text-xs text-slate-500 tabular-nums">{searchRows.length} matches</span>
            </div>
            <ExplorerTable rows={searchRows} loading={searchResult.isLoading} />
          </div>
        </div>
      )}

      {subTab === 'analytics' && analytics && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">Volume Breakdown by Flow</h2>
            <p className="mt-1 text-xs text-slate-500">Settled KES liquidity across core FloatLink channels.</p>
            <div className="mt-5 space-y-4">
              {analytics.byCategory.map((item) => {
                const pct = Math.round((item.volume / maxCategoryVol) * 100);
                return (
                  <div key={item.category}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700">{item.category}</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        {formatKes(item.volume, 0)}
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full bg-teal-700" style={{ width: `${Math.max(4, pct)}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">Network Settlement Integrity</h2>
            <p className="mt-1 text-xs text-slate-500">OrbitDB hash-chain & fee telemetry across active ledger.</p>
            <dl className="mt-5 divide-y divide-slate-100 text-sm">
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-slate-600">Total Platform Fees Collected</dt>
                <dd className="font-mono font-semibold text-slate-900 tabular-nums">{formatKes(analytics.totalFees)}</dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-slate-600">Verified OrbitDB Blocks</dt>
                <dd className="font-mono font-semibold text-slate-900 tabular-nums">{analytics.totalTransactions}</dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-slate-600">Latest Chain Tip</dt>
                <dd className="font-mono text-xs text-slate-700">
                  {feedRows[0]?.orbitHash ? `${feedRows[0].orbitHash.slice(0, 18)}...` : 'Genesis'}
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-slate-600">Accounting Model</dt>
                <dd className="flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <Shield className="h-3.5 w-3.5" />
                  Double-Entry Verified
                </dd>
              </div>
            </dl>
          </div>
        </div>
      )}
    </div>
  );
};

const ExplorerTable: React.FC<{ rows: ExplorerTx[]; loading: boolean }> = ({ rows, loading }) => {
  if (loading) {
    return (
      <div className="space-y-2 p-5">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-10 animate-pulse rounded bg-slate-100" />
        ))}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="px-5 py-12 text-center">
        <p className="text-sm font-medium text-slate-700">No matching ledger transactions found</p>
        <p className="mt-1 text-xs text-slate-500">Adjust your search query or execute a transfer to see live records.</p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <th className="px-4 py-2.5 font-medium">TXID</th>
            <th className="px-4 py-2.5 font-medium">Type</th>
            <th className="px-4 py-2.5 font-medium">Sender / Source</th>
            <th className="px-4 py-2.5 font-medium">Receiver / Agent</th>
            <th className="px-4 py-2.5 text-right font-medium">Amount</th>
            <th className="px-4 py-2.5 text-right font-medium">Fee</th>
            <th className="px-4 py-2.5 font-medium">Status</th>
            <th className="px-4 py-2.5 text-right font-medium">Timestamp</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((tx) => (
            <tr key={tx.id} className="hover:bg-slate-50/70">
              <td className="px-4 py-2.5 font-mono text-slate-900">
                <div className="flex items-center gap-1">
                  <span>{tx.txRef}</span>
                  <ArrowUpRight className="h-3 w-3 text-slate-400" />
                </div>
                <span className="text-[11px] text-slate-400">{tx.orbitHash.slice(0, 12)}</span>
              </td>
              <td className="px-4 py-2.5 text-slate-700">{CATEGORY_LABELS[tx.category] || tx.category}</td>
              <td className="px-4 py-2.5 font-medium text-slate-800">{tx.senderLabel}</td>
              <td className="px-4 py-2.5 font-medium text-slate-800">{tx.receiverLabel}</td>
              <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                {formatKes(tx.amount)}
              </td>
              <td className="px-4 py-2.5 text-right font-mono text-slate-600 tabular-nums">
                {formatKes(tx.fee)}
              </td>
              <td className="px-4 py-2.5">
                <span
                  className={`font-medium ${
                    tx.status === 'completed'
                      ? 'text-emerald-700'
                      : tx.status === 'failed' || tx.status === 'rolled_back'
                      ? 'text-red-700'
                      : 'text-amber-700'
                  }`}
                >
                  {tx.status.charAt(0).toUpperCase() + tx.status.slice(1)}
                </span>
              </td>
              <td className="px-4 py-2.5 text-right font-mono text-slate-500 tabular-nums">
                {formatShortTime(tx.timestamp)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
