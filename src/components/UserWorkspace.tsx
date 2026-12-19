import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import {
  Send,
  QrCode,
  TrendingUp,
  Clock,
  Store,
  ArrowLeftRight,
  Copy,
  Check,
  Bell,
  ArrowDownToLine,
  ArrowUpFromLine,
} from 'lucide-react';
import { apiRequest, formatKes, formatShortTime } from '../lib/api.ts';
import { getSocket } from '../lib/socket.ts';
import { useAuthStore } from '../store/useAuthStore.ts';

interface OverviewPayload {
  user: {
    id: string;
    fullName: string;
    email: string;
    phone: string;
    role: string;
  };
  overview: {
    fundingWalletId: string;
    interestWalletId: string;
    fundingBalance: number;
    lockedBalance: number;
    interestBalance: number;
    accruedInterest: number;
    annualRate: number;
    lastAccrualAt: string;
    dailyTransferred: number;
    dailyWithdrawn: number;
    dailyLimit: number;
    agentProfile: {
      id: string;
      agentCode: string;
      businessName: string;
      status: string;
      floatBalance: number;
      commissionBalance: number;
    } | null;
    agentApplication: {
      id: string;
      businessName: string;
      county: string;
      status: string;
      reviewNote?: string | null;
      createdAt: string;
    } | null;
  };
  transactions: Array<{
    id: string;
    tx_ref: string;
    tx_type: string;
    amount: number;
    fee: number;
    status: string;
    initiator_user_id: string;
    counterparty_user_id: string | null;
    initiator_name: string | null;
    counterparty_name: string | null;
    created_at: string;
  }>;
  ledgerEntries: Array<{
    id: string;
    transaction_id: string;
    wallet_type: string;
    entry_type: 'debit' | 'credit';
    amount: number;
    balance_after: number;
    description: string;
    created_at: string;
  }>;
  notifications: Array<{
    id: string;
    channel: string;
    kafka_topic: string;
    subject: string;
    body: string;
    created_at: string;
  }>;
  scheduledTransfers: Array<{
    id: string;
    recipient_name: string;
    recipient_identifier: string;
    amount: number;
    cadence: string;
    next_run_at: string;
    status: string;
    attempts: number;
    last_error: string | null;
  }>;
  pendingWithdrawals: Array<{
    id: string;
    amount: number;
    fee: number;
    status: string;
    otp_expires_at: string;
  }>;
}

interface DirectoryParticipant {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  role: string;
  agentBusinessName?: string | null;
}

type UserTab = 'overview' | 'send_receive' | 'interest' | 'scheduled' | 'agent_apply';

function clientCalcP2PFee(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (amount <= 100) return 0.1;
  if (amount <= 1_000) return 1;
  if (amount <= 10_000) return 10;
  if (amount <= 100_000) return 100;
  if (amount <= 1_000_000) return 1_000;
  return 2_000;
}

export const UserWorkspace: React.FC = () => {
  const { user, setAuthModalOpen, pushToast } = useAuthStore();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<UserTab>('overview');
  const [activitySubTab, setActivitySubTab] = useState<'transactions' | 'ledger' | 'notifications'>('transactions');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Forms state
  const [recipientIdentifier, setRecipientIdentifier] = useState('');
  const [p2pAmount, setP2pAmount] = useState('');
  const [p2pPin, setP2pPin] = useState('');
  const [p2pNote, setP2pNote] = useState('');
  const [resolvedRecipient, setResolvedRecipient] = useState<{ fullName: string; phone: string; lookupMethod: string } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Deposit & Withdrawals
  const [depositAmount, setDepositAmount] = useState('');
  const [depositRail, setDepositRail] = useState('M-Pesa Express');
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawMethod, setWithdrawMethod] = useState<'agent' | 'third_party'>('agent');
  const [withdrawPin, setWithdrawPin] = useState('');
  const [generatedOtp, setGeneratedOtp] = useState<{ withdrawalId: string; otpCode: string; amount: number; fee: number } | null>(null);

  // Interest Wallet
  const [walletDirection, setWalletDirection] = useState<'funding_to_interest' | 'interest_to_funding'>('funding_to_interest');
  const [walletMoveAmount, setWalletMoveAmount] = useState('');
  const [walletMovePin, setWalletMovePin] = useState('');
  const [accrualDays, setAccrualDays] = useState('30');

  // Scheduled Transfers
  const [schedRecipient, setSchedRecipient] = useState('');
  const [schedAmount, setSchedAmount] = useState('');
  const [schedCadence, setSchedCadence] = useState<'once' | 'daily' | 'weekly' | 'monthly'>('daily');
  const [schedDelaySec, setSchedDelaySec] = useState('10');
  const [schedPin, setSchedPin] = useState('');

  // Agent Application & Min Float
  const [bizName, setBizName] = useState('');
  const [county, setCounty] = useState('Nairobi');
  const [locationDetail, setLocationDetail] = useState('');
  const [nationalId, setNationalId] = useState('');
  const [agentPin, setAgentPin] = useState('');
  const [minFloatAmount, setMinFloatAmount] = useState('50000');
  const [minFloatPin, setMinFloatPin] = useState('');

  const overviewQuery = useQuery({
    queryKey: ['wallet-overview', user?.id],
    queryFn: () => apiRequest<OverviewPayload>('/api/wallet/overview'),
    enabled: Boolean(user),
  });

  const directoryQuery = useQuery({
    queryKey: ['directory'],
    queryFn: () => apiRequest<{ participants: DirectoryParticipant[] }>('/api/directory'),
    enabled: Boolean(user),
  });

  useEffect(() => {
    if (!user) return;
    const socket = getSocket();
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: ['wallet-overview', user.id] });
    };
    socket.on('wallet:balance_updated', refresh);
    socket.on('notification:new', refresh);
    return () => {
      socket.off('wallet:balance_updated', refresh);
      socket.off('notification:new', refresh);
    };
  }, [user, queryClient]);

  if (!user) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <h2 className="text-xl font-semibold text-slate-900">Sign in to access your FloatLink Wallets</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
          Create a Kenyan digital wallet account to send P2P transfers, earn 15% daily compound interest, schedule BullMQ payments, and apply as an agent.
        </p>
        <button
          type="button"
          onClick={() => setAuthModalOpen(true)}
          className="mt-5 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-teal-800"
        >
          Sign In or Create Account
        </button>
      </div>
    );
  }

  const data = overviewQuery.data;
  const ov = data?.overview;
  const feePreview = clientCalcP2PFee(Number(p2pAmount));

  function copyValue(key: string, val: string) {
    void navigator.clipboard?.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  }

  async function refreshOverview() {
    await queryClient.invalidateQueries({ queryKey: ['wallet-overview', user?.id] });
    await queryClient.invalidateQueries({ queryKey: ['explorer-feed'] });
  }

  async function handleValidateRecipient() {
    if (!recipientIdentifier.trim()) return;
    try {
      const res = await apiRequest<{ fullName: string; phone: string; lookupMethod: string }>('/api/transfers/resolve', {
        method: 'POST',
        body: JSON.stringify({ identifier: recipientIdentifier }),
      });
      setResolvedRecipient(res);
    } catch (err) {
      setResolvedRecipient(null);
      pushToast({ title: 'Lookup Failed', message: err instanceof Error ? err.message : 'Not found', tone: 'error' });
    }
  }

  async function handleP2PSend(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction('p2p');
    try {
      const res = await apiRequest<{ txRef: string; amount: number; fee: number; recipientName: string }>('/api/transfers/p2p', {
        method: 'POST',
        body: JSON.stringify({
          recipientIdentifier,
          amount: Number(p2pAmount),
          pin: p2pPin,
          note: p2pNote,
        }),
      });
      pushToast({
        title: 'Transfer Settled',
        message: `Sent ${formatKes(res.amount)} to ${res.recipientName} (Fee ${formatKes(res.fee)} · ${res.txRef})`,
        tone: 'success',
      });
      setP2pAmount('');
      setP2pPin('');
      setP2pNote('');
      await refreshOverview();
    } catch (err) {
      pushToast({ title: 'Transfer Blocked', message: err instanceof Error ? err.message : 'Failed', tone: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDirectDeposit(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction('deposit');
    try {
      const res = await apiRequest<{ txRef: string; amount: number }>('/api/wallet/deposit', {
        method: 'POST',
        body: JSON.stringify({ amount: Number(depositAmount), rail: depositRail }),
      });
      pushToast({ title: 'Deposit Credited', message: `${formatKes(res.amount)} added via ${depositRail} (${res.txRef})`, tone: 'success' });
      setDepositAmount('');
      await refreshOverview();
    } catch (err) {
      pushToast({ title: 'Deposit Error', message: err instanceof Error ? err.message : 'Failed', tone: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleWithdraw(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction('withdraw');
    try {
      if (withdrawMethod === 'third_party') {
        const res = await apiRequest<{ txRef: string; amount: number; fee: number }>('/api/wallet/withdraw-third-party', {
          method: 'POST',
          body: JSON.stringify({ amount: Number(withdrawAmount), pin: withdrawPin, destination: 'M-Pesa / Bank' }),
        });
        pushToast({
          title: 'Third-Party Withdrawal Complete',
          message: `Withdrew ${formatKes(res.amount)} (1% fee ${formatKes(res.fee)} · ${res.txRef})`,
          tone: 'success',
        });
        setGeneratedOtp(null);
      } else {
        const res = await apiRequest<{ withdrawalId: string; otpCode: string; amount: number; fee: number }>('/api/withdrawals/agent-otp', {
          method: 'POST',
          body: JSON.stringify({ amount: Number(withdrawAmount), pin: withdrawPin }),
        });
        setGeneratedOtp(res);
        pushToast({
          title: 'Agent Cash-Out OTP Ready',
          message: `Give ID ${res.withdrawalId} and OTP ${res.otpCode} to an active FloatLink Agent.`,
          tone: 'info',
        });
      }
      setWithdrawAmount('');
      setWithdrawPin('');
      await refreshOverview();
    } catch (err) {
      pushToast({ title: 'Withdrawal Error', message: err instanceof Error ? err.message : 'Failed', tone: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleWalletMove(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction('wallet_move');
    try {
      const res = await apiRequest<{ txRef: string }>('/api/wallet/internal-transfer', {
        method: 'POST',
        body: JSON.stringify({ direction: walletDirection, amount: Number(walletMoveAmount), pin: walletMovePin }),
      });
      pushToast({ title: 'Wallet Transfer Complete', message: `Moved ${formatKes(Number(walletMoveAmount))} (${res.txRef})`, tone: 'success' });
      setWalletMoveAmount('');
      setWalletMovePin('');
      await refreshOverview();
    } catch (err) {
      pushToast({ title: 'Transfer Error', message: err instanceof Error ? err.message : 'Failed', tone: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAccrueInterest() {
    setBusyAction('accrue');
    try {
      const res = await apiRequest<{ interestEarned: number; days: number }>('/api/wallet/interest/accrue', {
        method: 'POST',
        body: JSON.stringify({ days: Number(accrualDays) }),
      });
      pushToast({
        title: '15% Compound Interest Credited',
        message: `+${formatKes(res.interestEarned)} accrued over ${res.days} day(s).`,
        tone: 'success',
      });
      await refreshOverview();
    } catch (err) {
      pushToast({ title: 'Accrual Error', message: err instanceof Error ? err.message : 'Failed', tone: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleScheduleTransfer(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction('schedule');
    try {
      const runAt = new Date(Date.now() + Math.max(5, Number(schedDelaySec)) * 1000).toISOString();
      const res = await apiRequest<{ id: string; recipientName: string; cadence: string }>('/api/transfers/schedule', {
        method: 'POST',
        body: JSON.stringify({
          recipientIdentifier: schedRecipient,
          amount: Number(schedAmount),
          cadence: schedCadence,
          runAt,
          pin: schedPin,
        }),
      });
      pushToast({
        title: 'BullMQ Job Scheduled',
        message: `${res.cadence} payment to ${res.recipientName} queued (${res.id}).`,
        tone: 'success',
      });
      setSchedAmount('');
      setSchedPin('');
      await refreshOverview();
    } catch (err) {
      pushToast({ title: 'Schedule Error', message: err instanceof Error ? err.message : 'Failed', tone: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handlePauseJob(jobId: string) {
    try {
      await apiRequest(`/api/transfers/schedule/${jobId}/pause`, { method: 'POST' });
      await refreshOverview();
    } catch (err) {
      pushToast({ title: 'Error', message: err instanceof Error ? err.message : 'Failed', tone: 'error' });
    }
  }

  async function handleAgentApply(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction('agent_apply');
    try {
      const res = await apiRequest<{ applicationId: string }>('/api/agent/apply', {
        method: 'POST',
        body: JSON.stringify({ businessName: bizName, county, locationDetail, nationalId, pin: agentPin }),
      });
      pushToast({
        title: 'Agent Application Submitted',
        message: `KSH 5,000 fee deducted. Application ${res.applicationId} is Pending Admin Approval.`,
        tone: 'success',
      });
      setAgentPin('');
      await refreshOverview();
    } catch (err) {
      pushToast({ title: 'Application Error', message: err instanceof Error ? err.message : 'Failed', tone: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleMinFloatPurchase(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction('buy_float');
    try {
      const res = await apiRequest<{ floatAmount: number; amountPaid: number }>('/api/agent/purchase-float', {
        method: 'POST',
        body: JSON.stringify({ floatAmount: Number(minFloatAmount), pin: minFloatPin }),
      });
      pushToast({
        title: 'Float Purchase Paid (10% Discount)',
        message: `Paid ${formatKes(res.amountPaid)} for ${formatKes(res.floatAmount)} float. Awaiting Admin credit & activation.`,
        tone: 'success',
      });
      setMinFloatPin('');
      await refreshOverview();
    } catch (err) {
      pushToast({ title: 'Float Purchase Failed', message: err instanceof Error ? err.message : 'Failed', tone: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  const otherParticipants = (directoryQuery.data?.participants || []).filter((p) => p.id !== user.id);

  return (
    <div className="space-y-6">
      {/* Header + Sub-nav */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-end">
        <div>
          <p className="text-xs font-medium text-teal-700">
            User Digital Wallet · {user.id} · {user.phone}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">{user.fullName}</h1>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          {[
            { id: 'overview', label: 'Wallet & Cash Rails', icon: ArrowLeftRight },
            { id: 'send_receive', label: 'Send & Receive P2P', icon: Send },
            { id: 'interest', label: '15% Interest Savings', icon: TrendingUp },
            { id: 'scheduled', label: 'Scheduled (BullMQ)', icon: Clock },
            { id: 'agent_apply', label: 'Become an Agent', icon: Store },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as UserTab)}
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

      {/* Balance Strip */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs text-slate-500">Funding Wallet (Operational)</p>
          <p className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {ov ? formatKes(ov.fundingBalance) : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {ov ? `Locked: ${formatKes(ov.lockedBalance)} · ID ${ov.fundingWalletId}` : 'Loading...'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs text-slate-500">Interest Wallet (15% p.a. Daily Compound)</p>
          <p className="mt-1 font-mono text-2xl font-bold text-teal-800 tabular-nums">
            {ov ? formatKes(ov.interestBalance) : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {ov ? `Total interest earned: ${formatKes(ov.accruedInterest)}` : 'Loading...'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs text-slate-500">Daily Transfer & Withdrawal Limits</p>
          <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
            {ov ? `${formatKes(ov.dailyTransferred, 0)} / 2,000,000` : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {ov ? `Daily withdrawn: ${formatKes(ov.dailyWithdrawn, 0)} / KES 2,000,000` : 'Loading...'}
          </p>
        </div>
      </div>

      {tab === 'overview' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Direct Deposit */}
          <form onSubmit={handleDirectDeposit} className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center gap-2">
              <ArrowDownToLine className="h-4 w-4 text-teal-700" />
              <h2 className="text-sm font-semibold text-slate-900">Direct Deposit (M-Pesa / Bank Rail)</h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Credits your Funding Wallet via Temporal Workflow and emits a Kafka deposit confirmation.
            </p>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Rail</label>
                <select
                  value={depositRail}
                  onChange={(e) => setDepositRail(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  <option value="M-Pesa Express">M-Pesa Express</option>
                  <option value="PesaLink Bank Transfer">PesaLink Bank Transfer</option>
                  <option value="KCB Settlement Rail">KCB Settlement Rail</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Amount (KES)</label>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value)}
                  placeholder="e.g. 60000"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busyAction === 'deposit'}
              className="mt-4 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {busyAction === 'deposit' ? 'Settling Deposit...' : 'Deposit Funds'}
            </button>
          </form>

          {/* Withdrawals (Agent 2% OTP or Third-Party 1%) */}
          <form onSubmit={handleWithdraw} className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center gap-2">
              <ArrowUpFromLine className="h-4 w-4 text-teal-700" />
              <h2 className="text-sm font-semibold text-slate-900">Withdraw Funds</h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Agent Cash-Out (2% fee, generates 6-digit OTP) or Third-Party Bank/M-Pesa withdrawal (1% fee).
            </p>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Method</label>
                <select
                  value={withdrawMethod}
                  onChange={(e) => setWithdrawMethod(e.target.value as 'agent' | 'third_party')}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  <option value="agent">Agent OTP (2% fee)</option>
                  <option value="third_party">Third-Party (1% fee)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Amount (KES)</label>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  value={withdrawAmount}
                  onChange={(e) => setWithdrawAmount(e.target.value)}
                  placeholder="5000"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">4-Digit PIN</label>
                <input
                  type="password"
                  maxLength={4}
                  required
                  value={withdrawPin}
                  onChange={(e) => setWithdrawPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="PIN"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busyAction === 'withdraw'}
              className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {busyAction === 'withdraw'
                ? 'Processing...'
                : withdrawMethod === 'agent'
                ? 'Generate Agent Cash-Out OTP'
                : 'Withdraw via Third-Party (1% Fee)'}
            </button>

            {generatedOtp && (
              <div className="mt-4 rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs text-teal-900">
                <p className="font-semibold">Cash-Out OTP Generated (Valid 10 mins)</p>
                <p className="mt-1 font-mono">
                  Withdrawal ID: <strong>{generatedOtp.withdrawalId}</strong> · OTP: <strong>{generatedOtp.otpCode}</strong>
                </p>
                <p className="mt-1">
                  Amount: {formatKes(generatedOtp.amount)} · 2% Fee: {formatKes(generatedOtp.fee)}
                </p>
              </div>
            )}
          </form>
        </div>
      )}

      {tab === 'send_receive' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <form onSubmit={handleP2PSend} className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
            <h2 className="text-sm font-semibold text-slate-900">Instant P2P Transfer</h2>
            <p className="mt-1 text-xs text-slate-500">
              Send via Kenyan phone, email, User ID, or scanned QR code (`FLOATLINK:...`). Tiered fee applied automatically.
            </p>

            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Recipient (Phone, Email, User ID, or QR)</label>
                <div className="mt-1 flex gap-2">
                  <input
                    type="text"
                    required
                    value={recipientIdentifier}
                    onChange={(e) => {
                      setRecipientIdentifier(e.target.value);
                      setResolvedRecipient(null);
                    }}
                    placeholder="+254712345001, amina.wanjiku@floatlink.ke, or USR_..."
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                  <button
                    type="button"
                    onClick={handleValidateRecipient}
                    className="whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Verify Recipient
                  </button>
                </div>
                {resolvedRecipient && (
                  <p className="mt-1.5 text-xs font-medium text-emerald-700">
                    Verified: {resolvedRecipient.fullName} ({resolvedRecipient.phone}) · matched via {resolvedRecipient.lookupMethod}
                  </p>
                )}
              </div>

              {otherParticipants.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-slate-500">Quick recipients:</span>
                  {otherParticipants.slice(0, 5).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setRecipientIdentifier(p.phone);
                        setResolvedRecipient({ fullName: p.fullName, phone: p.phone, lookupMethod: 'phone' });
                      }}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 hover:border-teal-300 hover:bg-teal-50"
                    >
                      {p.fullName}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Amount (KES)</label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    required
                    value={p2pAmount}
                    onChange={(e) => setP2pAmount(e.target.value)}
                    placeholder="1500"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">4-Digit PIN</label>
                  <input
                    type="password"
                    maxLength={4}
                    required
                    value={p2pPin}
                    onChange={(e) => setP2pPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="PIN"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Reference Note</label>
                  <input
                    type="text"
                    value={p2pNote}
                    onChange={(e) => setP2pNote(e.target.value)}
                    placeholder="Optional memo"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
                <span className="text-slate-600">
                  Tiered Fee: <strong className="font-mono text-slate-900">{formatKes(feePreview)}</strong>
                </span>
                <span className="text-slate-600">
                  Total Debit:{' '}
                  <strong className="font-mono text-slate-900">
                    {formatKes((Number(p2pAmount) || 0) + feePreview)}
                  </strong>
                </span>
              </div>
            </div>

            <button
              type="submit"
              disabled={busyAction === 'p2p'}
              className="mt-4 flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-60"
            >
              <Send className="h-3.5 w-3.5" />
              {busyAction === 'p2p' ? 'Executing Temporal Workflow...' : 'Send Money Instantly'}
            </button>
          </form>

          {/* Receive Money QR Card */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center gap-2">
              <QrCode className="h-4 w-4 text-teal-700" />
              <h2 className="text-sm font-semibold text-slate-900">Receive via QR & ID</h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">Share your QR payload or identifiers for instant settlement.</p>

            <div className="mt-4 flex justify-center rounded-lg border border-slate-200 bg-slate-50 p-4">
              <QRCodeSVG value={`FLOATLINK:${user.id}`} size={148} bgColor="#F8FAFC" fgColor="#0F172A" />
            </div>

            <div className="mt-4 space-y-2 text-xs">
              {[
                { k: 'qr', label: 'QR Payload', val: `FLOATLINK:${user.id}` },
                { k: 'phone', label: 'Phone', val: user.phone },
                { k: 'email', label: 'Email', val: user.email },
              ].map((row) => (
                <div key={row.k} className="flex items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-1.5">
                  <div className="min-w-0">
                    <span className="text-slate-500">{row.label}: </span>
                    <span className="truncate font-mono text-slate-900">{row.val}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyValue(row.k, row.val)}
                    className="shrink-0 text-slate-500 hover:text-slate-900"
                    aria-label={`Copy ${row.label}`}
                  >
                    {copiedKey === row.k ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'interest' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <form onSubmit={handleWalletMove} className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">Move Funds: Funding ↔ Interest Wallet</h2>
            <p className="mt-1 text-xs text-slate-500">Zero-fee internal ledger transfers between operational and 15% savings wallets.</p>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Direction</label>
                <select
                  value={walletDirection}
                  onChange={(e) => setWalletDirection(e.target.value as 'funding_to_interest' | 'interest_to_funding')}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  <option value="funding_to_interest">Funding Wallet → Interest Wallet</option>
                  <option value="interest_to_funding">Interest Wallet → Funding Wallet</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Amount (KES)</label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    required
                    value={walletMoveAmount}
                    onChange={(e) => setWalletMoveAmount(e.target.value)}
                    placeholder="10000"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">4-Digit PIN</label>
                  <input
                    type="password"
                    maxLength={4}
                    required
                    value={walletMovePin}
                    onChange={(e) => setWalletMovePin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="PIN"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                  />
                </div>
              </div>
            </div>
            <button
              type="submit"
              disabled={busyAction === 'wallet_move'}
              className="mt-4 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {busyAction === 'wallet_move' ? 'Settling...' : 'Transfer Between Wallets'}
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">15% p.a. Daily Compound Interest Engine</h2>
            <p className="mt-1 text-xs text-slate-500">
              Formula: <span className="font-mono">A = P(1 + 0.15 / 365)^d</span>. Run daily accrual to credit earned yield via double-entry ledger.
            </p>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Accrual Period (Days)</label>
                <select
                  value={accrualDays}
                  onChange={(e) => setAccrualDays(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  <option value="1">1 Day</option>
                  <option value="7">7 Days</option>
                  <option value="30">30 Days</option>
                  <option value="90">90 Days</option>
                  <option value="365">365 Days (1 Year)</option>
                </select>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Projected Yield</p>
                <p className="mt-0.5 font-mono text-base font-semibold text-teal-800 tabular-nums">
                  {ov
                    ? `+${formatKes(
                        ov.interestBalance * Math.pow(1 + 0.15 / 365, Number(accrualDays)) - ov.interestBalance
                      )}`
                    : '—'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleAccrueInterest}
              disabled={busyAction === 'accrue' || !ov || ov.interestBalance <= 0}
              className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busyAction === 'accrue' ? 'Accruing Yield...' : 'Run Interest Accrual Cycle'}
            </button>
          </div>
        </div>
      )}

      {tab === 'scheduled' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <form onSubmit={handleScheduleTransfer} className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">Schedule Transfer (BullMQ)</h2>
            <p className="mt-1 text-xs text-slate-500">Queue one-time delayed or recurring payments with automatic retries and DLQ.</p>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Recipient (Phone, Email, or ID)</label>
                <input
                  type="text"
                  required
                  value={schedRecipient}
                  onChange={(e) => setSchedRecipient(e.target.value)}
                  placeholder="+254712345001"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Amount (KES)</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={schedAmount}
                    onChange={(e) => setSchedAmount(e.target.value)}
                    placeholder="500"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Cadence</label>
                  <select
                    value={schedCadence}
                    onChange={(e) => setSchedCadence(e.target.value as 'once' | 'daily' | 'weekly' | 'monthly')}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                  >
                    <option value="once">Once</option>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">First Run Delay (sec)</label>
                  <input
                    type="number"
                    min="5"
                    required
                    value={schedDelaySec}
                    onChange={(e) => setSchedDelaySec(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">4-Digit PIN</label>
                  <input
                    type="password"
                    maxLength={4}
                    required
                    value={schedPin}
                    onChange={(e) => setSchedPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="PIN"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                  />
                </div>
              </div>
            </div>
            <button
              type="submit"
              disabled={busyAction === 'schedule'}
              className="mt-4 w-full rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {busyAction === 'schedule' ? 'Queuing...' : 'Queue Scheduled Transfer'}
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white lg:col-span-2">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-slate-900">BullMQ Job Queue</h2>
            </div>
            {(data?.scheduledTransfers || []).length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No scheduled transfers queued yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="px-4 py-2.5 font-medium">Recipient</th>
                      <th className="px-4 py-2.5 text-right font-medium">Amount</th>
                      <th className="px-4 py-2.5 font-medium">Cadence</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium">Next Run</th>
                      <th className="px-4 py-2.5 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(data?.scheduledTransfers || []).map((job) => (
                      <tr key={job.id}>
                        <td className="px-4 py-2.5 font-medium text-slate-900">{job.recipient_name}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatKes(job.amount)}</td>
                        <td className="px-4 py-2.5 capitalize text-slate-700">{job.cadence}</td>
                        <td className="px-4 py-2.5">
                          <span className={job.status === 'dlq' ? 'font-medium text-red-700' : job.status === 'completed' ? 'font-medium text-emerald-700' : 'text-slate-700'}>
                            {job.status.toUpperCase()}
                          </span>
                          {job.last_error && <p className="text-[11px] text-red-600">{job.last_error}</p>}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-500">{formatShortTime(job.next_run_at)}</td>
                        <td className="px-4 py-2.5 text-right">
                          {job.status === 'scheduled' && (
                            <button
                              type="button"
                              onClick={() => handlePauseJob(job.id)}
                              className="text-xs font-medium text-slate-600 hover:text-red-700"
                            >
                              Pause
                            </button>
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

      {tab === 'agent_apply' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">Agent Onboarding Status</h2>
            <p className="mt-1 text-xs text-slate-500">
              Flow: Apply (KSH 5,000 fee) → Admin Approval → Buy Min KSH 50,000 Float (10% discount = KSH 45,000) → Admin Credit → Active Agent.
            </p>

            {ov?.agentProfile && (
              <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs">
                <p className="font-semibold text-slate-900">
                  {ov.agentProfile.businessName} · <span className="font-mono">{ov.agentProfile.agentCode}</span>
                </p>
                <p className="mt-1 text-slate-600">
                  Agent Status: <strong className="uppercase text-teal-800">{ov.agentProfile.status.replace(/_/g, ' ')}</strong>
                </p>
                <p className="mt-1 font-mono text-slate-700">
                  Float Balance: {formatKes(ov.agentProfile.floatBalance)} · Commission: {formatKes(ov.agentProfile.commissionBalance)}
                </p>
              </div>
            )}

            {ov?.agentApplication && (
              <div className="mt-4 rounded-lg border border-slate-200 p-4 text-xs">
                <p className="text-slate-500">Latest Application ({ov.agentApplication.id})</p>
                <p className="mt-1 font-semibold text-slate-900">
                  {ov.agentApplication.businessName} — {ov.agentApplication.county}
                </p>
                <p className="mt-1">
                  Status: <strong className="uppercase text-amber-700">{ov.agentApplication.status.replace(/_/g, ' ')}</strong>
                </p>
                {ov.agentApplication.reviewNote && (
                  <p className="mt-1 text-slate-600">Note: {ov.agentApplication.reviewNote}</p>
                )}
              </div>
            )}

            {ov?.agentApplication?.status === 'approved_awaiting_float' && (
              <form onSubmit={handleMinFloatPurchase} className="mt-4 space-y-3 border-t border-slate-200 pt-4">
                <h3 className="text-xs font-semibold text-slate-900">Step 3: Purchase Minimum Float (10% Discount)</h3>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Float Face Value (Min 50,000)</label>
                    <input
                      type="number"
                      min="50000"
                      required
                      value={minFloatAmount}
                      onChange={(e) => setMinFloatAmount(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">4-Digit PIN</label>
                    <input
                      type="password"
                      maxLength={4}
                      required
                      value={minFloatPin}
                      onChange={(e) => setMinFloatPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                </div>
                <p className="text-xs text-slate-600">
                  Payable (90% after 10% discount):{' '}
                  <strong className="font-mono text-slate-900">{formatKes((Number(minFloatAmount) || 0) * 0.9)}</strong>
                </p>
                <button
                  type="submit"
                  disabled={busyAction === 'buy_float'}
                  className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
                >
                  {busyAction === 'buy_float' ? 'Paying...' : 'Pay & Submit Float Purchase'}
                </button>
              </form>
            )}
          </div>

          {!ov?.agentApplication && (
            <form onSubmit={handleAgentApply} className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-slate-900">Apply to Become a FloatLink Agent</h2>
              <p className="mt-1 text-xs text-slate-500">
                Requires KYC details and deducts the KSH 5,000 agent registration fee from your Funding Wallet.
              </p>
              <div className="mt-4 space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Business / Shop Name</label>
                  <input
                    type="text"
                    required
                    value={bizName}
                    onChange={(e) => setBizName(e.target.value)}
                    placeholder="e.g. Rift Valley Float Point"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">County</label>
                    <input
                      type="text"
                      required
                      value={county}
                      onChange={(e) => setCounty(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Kenyan National ID</label>
                    <input
                      type="text"
                      required
                      value={nationalId}
                      onChange={(e) => setNationalId(e.target.value)}
                      placeholder="e.g. 32901844"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Street / Stall Location</label>
                    <input
                      type="text"
                      required
                      value={locationDetail}
                      onChange={(e) => setLocationDetail(e.target.value)}
                      placeholder="Kimathi St, Shop 12"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">4-Digit PIN (KSH 5,000 Fee)</label>
                    <input
                      type="password"
                      maxLength={4}
                      required
                      value={agentPin}
                      onChange={(e) => setAgentPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                </div>
              </div>
              <button
                type="submit"
                disabled={busyAction === 'agent_apply'}
                className="mt-4 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
              >
                {busyAction === 'agent_apply' ? 'Submitting KYC...' : 'Submit Application & Pay KES 5,000'}
              </button>
            </form>
          )}
        </div>
      )}

      {/* Bottom Activity Section: Transactions / Double-Entry Ledger / Kafka Notifications */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-3">
          <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setActivitySubTab('transactions')}
              className={`rounded-md px-3 py-1 text-xs font-medium ${
                activitySubTab === 'transactions' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Transaction History ({data?.transactions.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setActivitySubTab('ledger')}
              className={`rounded-md px-3 py-1 text-xs font-medium ${
                activitySubTab === 'ledger' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Double-Entry Ledger ({data?.ledgerEntries.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setActivitySubTab('notifications')}
              className={`flex items-center gap-1 rounded-md px-3 py-1 text-xs font-medium ${
                activitySubTab === 'notifications' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              <Bell className="h-3 w-3" />
              Kafka Notifications ({data?.notifications.length ?? 0})
            </button>
          </div>
        </div>

        {activitySubTab === 'transactions' && (
          <div className="overflow-x-auto">
            {(data?.transactions || []).length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No wallet transactions yet. Make a direct deposit or transfer to start.</div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="px-4 py-2.5 font-medium">Reference</th>
                    <th className="px-4 py-2.5 font-medium">Type</th>
                    <th className="px-4 py-2.5 font-medium">Parties</th>
                    <th className="px-4 py-2.5 text-right font-medium">Amount</th>
                    <th className="px-4 py-2.5 text-right font-medium">Fee</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 text-right font-medium">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.transactions || []).map((tx) => (
                    <tr key={tx.id}>
                      <td className="px-4 py-2.5 font-mono text-slate-900">{tx.tx_ref}</td>
                      <td className="px-4 py-2.5 text-slate-700">{tx.tx_type.replace(/_/g, ' ')}</td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {tx.initiator_name || 'System'} → {tx.counterparty_name || 'External / Platform'}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {formatKes(tx.amount)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-slate-500 tabular-nums">{formatKes(tx.fee)}</td>
                      <td className="px-4 py-2.5 font-medium text-emerald-700">{tx.status}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-slate-500">{formatShortTime(tx.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {activitySubTab === 'ledger' && (
          <div className="overflow-x-auto">
            {(data?.ledgerEntries || []).length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No ledger entries recorded yet.</div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="px-4 py-2.5 font-medium">Entry ID</th>
                    <th className="px-4 py-2.5 font-medium">Wallet</th>
                    <th className="px-4 py-2.5 font-medium">Type</th>
                    <th className="px-4 py-2.5 font-medium">Description</th>
                    <th className="px-4 py-2.5 text-right font-medium">Amount</th>
                    <th className="px-4 py-2.5 text-right font-medium">Balance After</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.ledgerEntries || []).map((e) => (
                    <tr key={e.id}>
                      <td className="px-4 py-2.5 font-mono text-slate-600">{e.id}</td>
                      <td className="px-4 py-2.5 text-slate-700">{e.wallet_type}</td>
                      <td className={`px-4 py-2.5 font-mono font-semibold uppercase ${e.entry_type === 'credit' ? 'text-emerald-700' : 'text-red-700'}`}>
                        {e.entry_type}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{e.description}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatKes(e.amount)}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {formatKes(e.balance_after)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {activitySubTab === 'notifications' && (
          <div className="divide-y divide-slate-100">
            {(data?.notifications || []).length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No Kafka notification events delivered yet.</div>
            ) : (
              (data?.notifications || []).map((n) => (
                <div key={n.id} className="flex flex-col justify-between gap-2 px-5 py-3 sm:flex-row sm:items-center">
                  <div>
                    <p className="text-xs font-semibold text-slate-900">
                      [{n.channel.toUpperCase()}] {n.subject}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-600">{n.body}</p>
                  </div>
                  <div className="shrink-0 text-right font-mono text-[11px] text-slate-500">
                    <div>{n.kafka_topic}</div>
                    <div>{formatShortTime(n.created_at)}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
