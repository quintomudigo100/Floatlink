import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowUpFromLine, Coins, Store } from 'lucide-react';
import { apiRequest, formatKes, formatShortTime } from '../lib/api.ts';
import { useAuthStore } from '../store/useAuthStore.ts';

interface AgentOverviewData {
  overview: {
    fundingBalance: number;
    agentProfile: {
      id: string;
      agentCode: string;
      businessName: string;
      county: string;
      status: string;
      floatBalance: number;
      commissionBalance: number;
      totalCommissionEarned: number;
    } | null;
    agentApplication: {
      id: string;
      businessName: string;
      status: string;
    } | null;
  };
  floatPurchases: Array<{
    id: string;
    float_amount: number;
    amount_paid: number;
    status: string;
    created_at: string;
  }>;
  transactions: Array<{
    id: string;
    tx_ref: string;
    tx_type: string;
    amount: number;
    fee: number;
    counterparty_name: string | null;
    created_at: string;
  }>;
}

export const AgentWorkspace: React.FC = () => {
  const { user, setAuthModalOpen, setWorkspace, pushToast } = useAuthStore();
  const queryClient = useQueryClient();

  const [cashInTarget, setCashInTarget] = useState('');
  const [cashInAmount, setCashInAmount] = useState('');
  const [cashInPin, setCashInPin] = useState('');

  const [withdrawalId, setWithdrawalId] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [cashOutPin, setCashOutPin] = useState('');

  const [floatFaceValue, setFloatFaceValue] = useState('50000');
  const [floatPin, setFloatPin] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const overviewQuery = useQuery({
    queryKey: ['wallet-overview', user?.id],
    queryFn: () => apiRequest<AgentOverviewData>('/api/wallet/overview'),
    enabled: Boolean(user),
  });

  if (!user) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <h2 className="text-xl font-semibold text-slate-900">Sign in to open Agent Banking Desk</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
          Verified FloatLink agents manage float at a 10% discount, perform customer Cash-In & Cash-Out, and earn live commissions.
        </p>
        <button
          type="button"
          onClick={() => setAuthModalOpen(true)}
          className="mt-5 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-teal-800"
        >
          Sign In
        </button>
      </div>
    );
  }

  const agent = overviewQuery.data?.overview.agentProfile;

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ['wallet-overview', user?.id] });
    await queryClient.invalidateQueries({ queryKey: ['explorer-feed'] });
  }

  async function handleCashIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy('cash_in');
    try {
      const res = await apiRequest<{ txRef: string; amount: number; commission: number; customerName: string }>('/api/agent/cash-in', {
        method: 'POST',
        body: JSON.stringify({ targetIdentifier: cashInTarget, amount: Number(cashInAmount), pin: cashInPin }),
      });
      pushToast({
        title: 'Cash-In Completed',
        message: `Deposited ${formatKes(res.amount)} to ${res.customerName}. Commission earned: ${formatKes(res.commission)} (${res.txRef})`,
        tone: 'success',
      });
      setCashInAmount('');
      setCashInPin('');
      await refresh();
    } catch (err) {
      pushToast({ title: 'Cash-In Failed', message: err instanceof Error ? err.message : 'Error', tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function handleCashOut(e: React.FormEvent) {
    e.preventDefault();
    setBusy('cash_out');
    try {
      const res = await apiRequest<{ txRef: string; amount: number; agentCommission: number; customerName: string }>('/api/agent/cash-out', {
        method: 'POST',
        body: JSON.stringify({ withdrawalId, otpCode, pin: cashOutPin }),
      });
      pushToast({
        title: 'Cash-Out Settled',
        message: `Verified OTP for ${res.customerName}. Float reimbursed ${formatKes(res.amount)} + commission ${formatKes(res.agentCommission)} (${res.txRef}).`,
        tone: 'success',
      });
      setWithdrawalId('');
      setOtpCode('');
      setCashOutPin('');
      await refresh();
    } catch (err) {
      pushToast({ title: 'Cash-Out Failed', message: err instanceof Error ? err.message : 'Error', tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function handleBuyFloat(e: React.FormEvent) {
    e.preventDefault();
    setBusy('buy_float');
    try {
      const res = await apiRequest<{ floatAmount: number; amountPaid: number }>('/api/agent/purchase-float', {
        method: 'POST',
        body: JSON.stringify({ floatAmount: Number(floatFaceValue), pin: floatPin }),
      });
      pushToast({
        title: 'Float Order Placed',
        message: `Paid ${formatKes(res.amountPaid)} for ${formatKes(res.floatAmount)} float (10% discount). Admin credit pending.`,
        tone: 'success',
      });
      setFloatPin('');
      await refresh();
    } catch (err) {
      pushToast({ title: 'Float Order Failed', message: err instanceof Error ? err.message : 'Error', tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  if (!agent || agent.status !== 'active') {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8">
        <div className="flex items-start gap-3">
          <Store className="mt-0.5 h-5 w-5 text-teal-700" />
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Agent Activation Required</h2>
            <p className="mt-1 text-sm text-slate-600">
              {agent
                ? `Your agent profile (${agent.businessName} · ${agent.agentCode}) is currently "${agent.status.replace(/_/g, ' ')}". Purchase minimum KSH 50,000 float at 10% discount and have an Admin credit it to activate.`
                : 'To access Cash-In, Cash-Out, and Float Purchase tools, complete Agent Onboarding in your User Wallet (KSH 5,000 registration fee + Admin approval + KSH 50,000 minimum float).'}
            </p>
            <button
              type="button"
              onClick={() => setWorkspace('user')}
              className="mt-4 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
            >
              Go to User Wallet Onboarding
            </button>
          </div>
        </div>
      </div>
    );
  }

  const agentTxs = (overviewQuery.data?.transactions || []).filter((t) =>
    ['agent_cash_in', 'agent_cash_out', 'float_purchase', 'treasury_transfer'].includes(t.tx_type)
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-teal-700">
            Active Agent Desk · {agent.agentCode} · {agent.county}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">{agent.businessName}</h1>
        </div>
        <div className="text-right text-xs text-slate-500">
          Operational Funding Wallet:{' '}
          <strong className="font-mono text-slate-900">{formatKes(overviewQuery.data?.overview.fundingBalance || 0)}</strong>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs text-slate-500">Available Agent Float</p>
          <p className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">{formatKes(agent.floatBalance)}</p>
          <p className="mt-1 text-xs text-slate-500">Used for customer Cash-In deposits</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs text-slate-500">Commission Balance</p>
          <p className="mt-1 font-mono text-2xl font-bold text-teal-800 tabular-nums">{formatKes(agent.commissionBalance)}</p>
          <p className="mt-1 text-xs text-slate-500">0.5% Cash-In · 1% Cash-Out share</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs text-slate-500">Lifetime Commissions Earned</p>
          <p className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">{formatKes(agent.totalCommissionEarned)}</p>
          <p className="mt-1 text-xs text-slate-500">Verified double-entry payouts</p>
        </div>
      </div>

      {/* Operations Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Cash-In */}
        <form onSubmit={handleCashIn} className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <ArrowDownToLine className="h-4 w-4 text-teal-700" />
            <h2 className="text-sm font-semibold text-slate-900">Agent Cash-In (Customer Deposit)</h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">Accept cash and credit customer wallet from your float.</p>
          <div className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Customer Phone, Email, or ID</label>
              <input
                type="text"
                required
                value={cashInTarget}
                onChange={(e) => setCashInTarget(e.target.value)}
                placeholder="+254712345001"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Amount (KES)</label>
                <input
                  type="number"
                  min="1"
                  required
                  value={cashInAmount}
                  onChange={(e) => setCashInAmount(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Agent PIN</label>
                <input
                  type="password"
                  maxLength={4}
                  required
                  value={cashInPin}
                  onChange={(e) => setCashInPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
            </div>
          </div>
          <button
            type="submit"
            disabled={busy === 'cash_in'}
            className="mt-4 w-full rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
          >
            {busy === 'cash_in' ? 'Processing...' : 'Execute Cash-In'}
          </button>
        </form>

        {/* Cash-Out */}
        <form onSubmit={handleCashOut} className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <ArrowUpFromLine className="h-4 w-4 text-teal-700" />
            <h2 className="text-sm font-semibold text-slate-900">Agent Cash-Out (Verify OTP)</h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">Verify customer OTP to dispense cash (2% fee; 1% agent share).</p>
          <div className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Withdrawal Request ID</label>
              <input
                type="text"
                required
                value={withdrawalId}
                onChange={(e) => setWithdrawalId(e.target.value)}
                placeholder="WDR_..."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Customer 6-Digit OTP</label>
                <input
                  type="text"
                  maxLength={6}
                  required
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Agent PIN</label>
                <input
                  type="password"
                  maxLength={4}
                  required
                  value={cashOutPin}
                  onChange={(e) => setCashOutPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
            </div>
          </div>
          <button
            type="submit"
            disabled={busy === 'cash_out'}
            className="mt-4 w-full rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
          >
            {busy === 'cash_out' ? 'Verifying...' : 'Verify OTP & Settle Cash-Out'}
          </button>
        </form>

        {/* Buy Float at 10% Discount */}
        <form onSubmit={handleBuyFloat} className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <Coins className="h-4 w-4 text-teal-700" />
            <h2 className="text-sm font-semibold text-slate-900">Buy Float (10% Discount)</h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">Min KSH 50,000 float. Pay 90% from Funding Wallet; receive 100% float.</p>
          <div className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Float Face Value (KES)</label>
              <input
                type="number"
                min="50000"
                required
                value={floatFaceValue}
                onChange={(e) => setFloatFaceValue(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Agent PIN</label>
              <input
                type="password"
                maxLength={4}
                required
                value={floatPin}
                onChange={(e) => setFloatPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <p className="text-xs text-slate-600">
              Cost (90%): <strong className="font-mono text-slate-900">{formatKes((Number(floatFaceValue) || 0) * 0.9)}</strong>
            </p>
          </div>
          <button
            type="submit"
            disabled={busy === 'buy_float'}
            className="mt-4 w-full rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
          >
            {busy === 'buy_float' ? 'Ordering...' : 'Purchase Discounted Float'}
          </button>
        </form>
      </div>

      {/* Agent Transactions */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">Agent Activity & Float History</h2>
        </div>
        <div className="overflow-x-auto">
          {agentTxs.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">No agent operations recorded yet.</div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="px-4 py-2.5 font-medium">Reference</th>
                  <th className="px-4 py-2.5 font-medium">Operation</th>
                  <th className="px-4 py-2.5 font-medium">Customer / Counterparty</th>
                  <th className="px-4 py-2.5 text-right font-medium">Amount</th>
                  <th className="px-4 py-2.5 text-right font-medium">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {agentTxs.map((t) => (
                  <tr key={t.id}>
                    <td className="px-4 py-2.5 font-mono text-slate-900">{t.tx_ref}</td>
                    <td className="px-4 py-2.5 text-slate-700">{t.tx_type.replace(/_/g, ' ')}</td>
                    <td className="px-4 py-2.5 text-slate-700">{t.counterparty_name || 'Platform'}</td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {formatKes(t.amount)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-slate-500">{formatShortTime(t.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
