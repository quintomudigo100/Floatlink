import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert, Landmark, Users, CheckCircle2, XCircle, Activity } from 'lucide-react';
import { apiRequest, formatKes, formatShortTime } from '../lib/api.ts';
import { getSocket } from '../lib/socket.ts';
import { useAuthStore } from '../store/useAuthStore.ts';

interface AdminOverview {
  treasury: {
    floatCap: number;
    treasuryRemaining: number;
    circulatingFloat: number;
    platformRevenue: number;
    commissionPool: number;
  };
  users: Array<{
    id: string;
    full_name: string;
    email: string;
    phone: string;
    role: string;
    status: string;
    funding_balance: number;
    interest_balance: number;
  }>;
  agents: Array<{
    id: string;
    user_id: string;
    agent_code: string;
    business_name: string;
    county: string;
    status: string;
    float_balance: number;
    commission_balance: number;
    total_commission_earned: number;
    full_name: string;
  }>;
  applications: Array<{
    id: string;
    user_id: string;
    full_name: string;
    email: string;
    phone: string;
    business_name: string;
    county: string;
    location_detail: string;
    national_id: string;
    registration_fee_paid: number;
    status: string;
    created_at: string;
  }>;
  floatPurchases: Array<{
    id: string;
    user_id: string;
    full_name: string;
    business_name: string | null;
    agent_code: string | null;
    float_amount: number;
    amount_paid: number;
    status: string;
    created_at: string;
  }>;
  fraudLogs: Array<{
    id: string;
    rule_triggered: string;
    severity: string;
    details: string;
    amount: number | null;
    resolved: number;
    full_name: string | null;
    created_at: string;
  }>;
  auditLogs: Array<{
    id: string;
    workflow_id: string;
    action: string;
    status: string;
    steps: string;
    created_at: string;
  }>;
  feeBreakdown: Array<{
    fee_type: string;
    count: number;
    total_fee: number;
    platform_revenue: number;
    agent_commission: number;
  }>;
  recentKafkaEvents: Array<{
    id: string;
    topic: string;
    timestamp: string;
    correlationId: string;
  }>;
}

type AdminTab = 'treasury' | 'approvals' | 'directory' | 'monitoring';

export const AdminWorkspace: React.FC = () => {
  const { user, setAuthModalOpen, pushToast } = useAuthStore();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<AdminTab>('treasury');
  const [adminClaimed, setAdminClaimed] = useState(true);

  const [targetType, setTargetType] = useState<'user' | 'agent' | 'user_via_agent'>('user');
  const [targetIdentifier, setTargetIdentifier] = useState('');
  const [treasuryAmount, setTreasuryAmount] = useState('');
  const [treasuryNote, setTreasuryNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ adminClaimed: boolean }>('/api/auth/bootstrap-status')
      .then((res) => setAdminClaimed(res.adminClaimed))
      .catch(() => setAdminClaimed(true));
  }, [user]);

  const adminQuery = useQuery({
    queryKey: ['admin-overview', user?.id],
    queryFn: () => apiRequest<AdminOverview>('/api/admin/overview'),
    enabled: user?.role === 'admin',
  });

  useEffect(() => {
    if (user?.role !== 'admin') return;
    const socket = getSocket();
    const onFraud = () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-overview', user.id] });
    };
    socket.on('admin:fraud_alert', onFraud);
    return () => {
      socket.off('admin:fraud_alert', onFraud);
    };
  }, [user, queryClient]);

  if (!user || user.role !== 'admin') {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <ShieldAlert className="mx-auto h-8 w-8 text-slate-700" />
        <h2 className="mt-3 text-xl font-semibold text-slate-900">Admin Treasury Access Restricted</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
          {!adminClaimed
            ? 'No Treasury Admin has been claimed yet. Open Sign In and select "Claim Admin" to bootstrap the sole administrator account.'
            : 'Only registered Admin accounts can manage the KSH 1 Trillion Treasury, approve agents, and transfer system float.'}
        </p>
        <button
          type="button"
          onClick={() => setAuthModalOpen(true)}
          className="mt-5 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-teal-800"
        >
          {!adminClaimed ? 'Claim Treasury Admin Account' : 'Sign In as Admin'}
        </button>
      </div>
    );
  }

  const data = adminQuery.data;

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ['admin-overview', user?.id] });
    await queryClient.invalidateQueries({ queryKey: ['wallet-overview', user?.id] });
    await queryClient.invalidateQueries({ queryKey: ['explorer-feed'] });
  }

  async function handleTreasuryTransfer(e: React.FormEvent) {
    e.preventDefault();
    setBusy('treasury');
    try {
      const res = await apiRequest<{ txRef: string; amount: number; recipient: string }>('/api/admin/treasury/transfer', {
        method: 'POST',
        body: JSON.stringify({
          targetType,
          targetIdentifier,
          amount: Number(treasuryAmount),
          note: treasuryNote,
        }),
      });
      pushToast({
        title: 'Treasury Liquidity Issued',
        message: `Allocated ${formatKes(res.amount)} to ${res.recipient} (${res.txRef}).`,
        tone: 'success',
      });
      setTreasuryAmount('');
      setTreasuryNote('');
      await refresh();
    } catch (err) {
      pushToast({ title: 'Treasury Error', message: err instanceof Error ? err.message : 'Failed', tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function handleReviewApplication(id: string, decision: 'approve' | 'reject') {
    setBusy(id);
    try {
      await apiRequest(`/api/admin/agents/applications/${id}/review`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      pushToast({
        title: decision === 'approve' ? 'Agent Application Approved' : 'Application Declined',
        message: decision === 'approve' ? 'User can now purchase minimum KSH 50,000 float.' : 'Application marked rejected.',
        tone: 'success',
      });
      await refresh();
    } catch (err) {
      pushToast({ title: 'Review Failed', message: err instanceof Error ? err.message : 'Error', tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function handleCreditFloatPurchase(id: string) {
    setBusy(id);
    try {
      const res = await apiRequest<{ floatCredited: number; txRef: string }>(`/api/admin/float-purchases/${id}/credit`, {
        method: 'POST',
      });
      pushToast({
        title: 'Agent Float Credited & Activated',
        message: `Issued ${formatKes(res.floatCredited)} from Treasury (${res.txRef}).`,
        tone: 'success',
      });
      await refresh();
    } catch (err) {
      pushToast({ title: 'Credit Failed', message: err instanceof Error ? err.message : 'Error', tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function handleToggleUserStatus(targetId: string, nextStatus: 'active' | 'suspended') {
    try {
      await apiRequest(`/api/admin/users/${targetId}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus }),
      });
      await refresh();
    } catch (err) {
      pushToast({ title: 'Status Update Failed', message: err instanceof Error ? err.message : 'Error', tone: 'error' });
    }
  }

  async function handleResolveFraud(id: string) {
    try {
      await apiRequest(`/api/admin/fraud/${id}/resolve`, { method: 'POST' });
      await refresh();
    } catch (err) {
      pushToast({ title: 'Error', message: err instanceof Error ? err.message : 'Error', tone: 'error' });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-end">
        <div>
          <p className="text-xs font-medium text-teal-700">Treasury Governance · KSH 1 Trillion Virtual Liquidity Cap</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">FloatLink Admin Console</h1>
        </div>
        <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
          {[
            { id: 'treasury', label: 'Treasury & Float', icon: Landmark },
            { id: 'approvals', label: 'Agent Approvals', icon: CheckCircle2 },
            { id: 'directory', label: 'Users & Agents', icon: Users },
            { id: 'monitoring', label: 'Fraud, Kafka & Temporal', icon: Activity },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as AdminTab)}
                className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  tab === item.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Treasury Metrics */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">System Float Cap</p>
          <p className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
            {data ? formatKes(data.treasury.floatCap, 0) : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">KSH 1 Trillion ceiling</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Treasury Reserve Remaining</p>
          <p className="mt-1 font-mono text-lg font-bold text-teal-800 tabular-nums">
            {data ? formatKes(data.treasury.treasuryRemaining, 0) : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">Unissued central float</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Circulating Float</p>
          <p className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
            {data ? formatKes(data.treasury.circulatingFloat, 0) : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">User + Interest + Agent Float</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Platform Revenue Balance</p>
          <p className="mt-1 font-mono text-lg font-bold text-emerald-700 tabular-nums">
            {data ? formatKes(data.treasury.platformRevenue) : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {data ? `Commission pool: ${formatKes(data.treasury.commissionPool)}` : 'Loading...'}
          </p>
        </div>
      </div>

      {tab === 'treasury' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <form onSubmit={handleTreasuryTransfer} className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">Treasury Liquidity Allocation (Admin Only)</h2>
            <p className="mt-1 text-xs text-slate-500">
              Transfer Treasury funds to User Wallets, Agent Float accounts, or Users via the Agent Desk.
            </p>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Allocation Channel</label>
                <select
                  value={targetType}
                  onChange={(e) => setTargetType(e.target.value as 'user' | 'agent' | 'user_via_agent')}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  <option value="user">Treasury → User Funding Wallet</option>
                  <option value="agent">Treasury → Agent Float Account</option>
                  <option value="user_via_agent">Treasury → User Wallet (via Agent Desk)</option>
                </select>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Target (Phone, Email, or User ID)</label>
                  <input
                    type="text"
                    required
                    value={targetIdentifier}
                    onChange={(e) => setTargetIdentifier(e.target.value)}
                    placeholder="+2547... or email"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Amount (KES)</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={treasuryAmount}
                    onChange={(e) => setTreasuryAmount(e.target.value)}
                    placeholder="100000"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Allocation Reason</label>
                <input
                  type="text"
                  value={treasuryNote}
                  onChange={(e) => setTreasuryNote(e.target.value)}
                  placeholder="Liquidity support, promotion, or refund"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy === 'treasury'}
              className="mt-4 rounded-lg bg-teal-700 px-5 py-2.5 text-xs font-medium text-white hover:bg-teal-800"
            >
              {busy === 'treasury' ? 'Executing Treasury Transfer...' : 'Issue Treasury Funds'}
            </button>
          </form>

          {/* Fee Analytics */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">Fee & Revenue Analytics</h2>
            <p className="mt-1 text-xs text-slate-500">Breakdown across P2P tiers, withdrawals (1%/2%), and agent onboarding.</p>
            <div className="mt-4 overflow-x-auto">
              {(data?.feeBreakdown || []).length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">No fees collected yet.</p>
              ) : (
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="px-3 py-2 font-medium">Fee Category</th>
                      <th className="px-3 py-2 text-right font-medium">Count</th>
                      <th className="px-3 py-2 text-right font-medium">Platform Rev</th>
                      <th className="px-3 py-2 text-right font-medium">Agent Share</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(data?.feeBreakdown || []).map((row) => (
                      <tr key={row.fee_type}>
                        <td className="px-3 py-2 text-slate-800">{row.fee_type.replace(/_/g, ' ')}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{row.count}</td>
                        <td className="px-3 py-2 text-right font-mono font-medium text-emerald-700 tabular-nums">
                          {formatKes(row.platform_revenue)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-slate-700 tabular-nums">
                          {formatKes(row.agent_commission)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'approvals' && (
        <div className="space-y-6">
          {/* Agent KYC Applications */}
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-slate-900">Agent Onboarding Applications (KSH 5,000 Fee Paid)</h2>
            </div>
            {(data?.applications || []).length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No agent applications submitted yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="px-4 py-2.5 font-medium">Applicant</th>
                      <th className="px-4 py-2.5 font-medium">Business & County</th>
                      <th className="px-4 py-2.5 font-medium">National ID</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(data?.applications || []).map((app) => (
                      <tr key={app.id}>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-900">{app.full_name}</div>
                          <div className="text-slate-500">{app.phone}</div>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-800">{app.business_name}</div>
                          <div className="text-slate-500">{app.county} · {app.location_detail}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-700">{app.national_id}</td>
                        <td className="px-4 py-2.5 font-medium uppercase text-slate-700">{app.status.replace(/_/g, ' ')}</td>
                        <td className="px-4 py-2.5 text-right">
                          {app.status === 'pending_approval' ? (
                            <div className="inline-flex gap-2">
                              <button
                                type="button"
                                disabled={busy === app.id}
                                onClick={() => handleReviewApplication(app.id, 'approve')}
                                className="inline-flex items-center gap-1 rounded bg-teal-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-teal-800"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={busy === app.id}
                                onClick={() => handleReviewApplication(app.id, 'reject')}
                                className="inline-flex items-center gap-1 rounded border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                              >
                                <XCircle className="h-3 w-3" />
                                Reject
                              </button>
                            </div>
                          ) : (
                            <span className="text-slate-400">Reviewed</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Pending Discounted Float Purchases */}
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-slate-900">Agent Float Purchases (10% Discount — Admin Credit Queue)</h2>
            </div>
            {(data?.floatPurchases || []).length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No float purchases submitted yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="px-4 py-2.5 font-medium">Agent / User</th>
                      <th className="px-4 py-2.5 text-right font-medium">Float Face Value</th>
                      <th className="px-4 py-2.5 text-right font-medium">Paid (90%)</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(data?.floatPurchases || []).map((fp) => (
                      <tr key={fp.id}>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-900">{fp.business_name || fp.full_name}</div>
                          <div className="font-mono text-slate-500">{fp.agent_code || fp.user_id}</div>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                          {formatKes(fp.float_amount)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                          {formatKes(fp.amount_paid)}
                        </td>
                        <td className="px-4 py-2.5 font-medium uppercase text-slate-700">{fp.status.replace(/_/g, ' ')}</td>
                        <td className="px-4 py-2.5 text-right">
                          {fp.status === 'pending_admin_credit' ? (
                            <button
                              type="button"
                              disabled={busy === fp.id}
                              onClick={() => handleCreditFloatPurchase(fp.id)}
                              className="rounded bg-teal-700 px-3 py-1 text-xs font-medium text-white hover:bg-teal-800"
                            >
                              Credit Float & Activate
                            </button>
                          ) : (
                            <span className="text-emerald-700">Credited</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'directory' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-slate-900">Registered Users ({data?.users.length ?? 0})</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="px-4 py-2.5 font-medium">User</th>
                    <th className="px-4 py-2.5 font-medium">Role</th>
                    <th className="px-4 py-2.5 text-right font-medium">Funding</th>
                    <th className="px-4 py-2.5 text-right font-medium">Interest</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 text-right font-medium">Control</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.users || []).map((u) => (
                    <tr key={u.id}>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{u.full_name}</div>
                        <div className="text-slate-500">{u.email} · {u.phone}</div>
                      </td>
                      <td className="px-4 py-2.5 uppercase text-slate-700">{u.role}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatKes(u.funding_balance)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatKes(u.interest_balance)}</td>
                      <td className={`px-4 py-2.5 font-medium ${u.status === 'active' ? 'text-emerald-700' : 'text-red-700'}`}>
                        {u.status}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {u.id !== user.id && (
                          <button
                            type="button"
                            onClick={() => handleToggleUserStatus(u.id, u.status === 'active' ? 'suspended' : 'active')}
                            className="text-xs font-medium text-slate-700 hover:text-teal-700"
                          >
                            {u.status === 'active' ? 'Suspend' : 'Activate'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-slate-900">Agent Network ({data?.agents.length ?? 0})</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="px-4 py-2.5 font-medium">Agent Code</th>
                    <th className="px-4 py-2.5 font-medium">Business & Owner</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 text-right font-medium">Float Balance</th>
                    <th className="px-4 py-2.5 text-right font-medium">Commissions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.agents || []).map((a) => (
                    <tr key={a.id}>
                      <td className="px-4 py-2.5 font-mono text-slate-900">{a.agent_code}</td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{a.business_name}</div>
                        <div className="text-slate-500">{a.full_name} · {a.county}</div>
                      </td>
                      <td className="px-4 py-2.5 font-medium uppercase text-slate-700">{a.status}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {formatKes(a.float_balance)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-teal-800 tabular-nums">
                        {formatKes(a.total_commission_earned)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'monitoring' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Fraud Logs */}
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-slate-900">Fraud & Limit Alerts</h2>
            </div>
            {(data?.fraudLogs || []).length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No fraud alerts triggered.</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {(data?.fraudLogs || []).map((f) => (
                  <div key={f.id} className="flex items-start justify-between gap-3 px-5 py-3 text-xs">
                    <div>
                      <p className="font-semibold text-red-700">
                        {f.rule_triggered} ({f.severity})
                      </p>
                      <p className="mt-0.5 text-slate-600">{f.details}</p>
                      <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                        {f.full_name || 'System'} · {formatShortTime(f.created_at)}
                      </p>
                    </div>
                    {!f.resolved ? (
                      <button
                        type="button"
                        onClick={() => handleResolveFraud(f.id)}
                        className="shrink-0 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Resolve
                      </button>
                    ) : (
                      <span className="shrink-0 text-[11px] text-emerald-700">Resolved</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Temporal Workflows & Kafka Events */}
          <div className="space-y-6">
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-5 py-3.5">
                <h2 className="text-sm font-semibold text-slate-900">Recent Kafka Events</h2>
              </div>
              {(data?.recentKafkaEvents || []).length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">No Kafka events published in this runtime session yet.</div>
              ) : (
                <div className="max-h-60 divide-y divide-slate-100 overflow-y-auto">
                  {(data?.recentKafkaEvents || []).slice(0, 15).map((ev) => (
                    <div key={ev.id} className="flex items-center justify-between px-5 py-2.5 text-xs">
                      <span className="font-mono font-medium text-teal-800">{ev.topic}</span>
                      <span className="font-mono text-[11px] text-slate-500">{formatShortTime(ev.timestamp)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-5 py-3.5">
                <h2 className="text-sm font-semibold text-slate-900">Temporal Workflow Audit Log</h2>
              </div>
              {(data?.auditLogs || []).length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">No workflows executed yet.</div>
              ) : (
                <div className="max-h-60 divide-y divide-slate-100 overflow-y-auto">
                  {(data?.auditLogs || []).slice(0, 15).map((a) => (
                    <div key={a.id} className="flex items-center justify-between px-5 py-2.5 text-xs">
                      <div>
                        <span className="font-mono text-slate-900">{a.workflow_id}</span>
                        <span className="ml-2 text-slate-600">{a.action}</span>
                      </div>
                      <span className={a.status === 'completed' ? 'font-medium text-emerald-700' : 'font-medium text-red-700'}>
                        {a.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
