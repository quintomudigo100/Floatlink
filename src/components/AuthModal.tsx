import React, { useEffect, useState } from 'react';
import { X, ShieldCheck, KeyRound, UserPlus } from 'lucide-react';
import { apiRequest, getDeviceFingerprint } from '../lib/api.ts';
import { identifySocket } from '../lib/socket.ts';
import { useAuthStore, type ClientUser } from '../store/useAuthStore.ts';

type AuthTab = 'login' | 'register' | 'claim_admin';

export const AuthModal: React.FC = () => {
  const { authModalOpen, setAuthModalOpen, setSession, pushToast } = useAuthStore();
  const [tab, setTab] = useState<AuthTab>('login');
  const [adminClaimed, setAdminClaimed] = useState<boolean>(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Login fields
  const [identifier, setIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Register / Claim Admin fields
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('+2547');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');

  useEffect(() => {
    if (!authModalOpen) return;
    setError(null);
    apiRequest<{ adminClaimed: boolean }>('/api/auth/bootstrap-status')
      .then((res) => setAdminClaimed(res.adminClaimed))
      .catch(() => setAdminClaimed(true));
  }, [authModalOpen]);

  if (!authModalOpen) return null;

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ user: ClientUser; token: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          identifier,
          password: loginPassword,
          deviceFingerprint: getDeviceFingerprint(),
        }),
      });
      setSession(res.user, res.token);
      identifySocket(res.token);
      pushToast({ title: 'Signed in', message: `Welcome back, ${res.user.fullName}.`, tone: 'success' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setLoading(false);
    }
  }

  async function handleRegisterOrClaim(e: React.FormEvent, isAdminClaim: boolean) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const endpoint = isAdminClaim ? '/api/auth/claim-admin' : '/api/auth/register';
      const res = await apiRequest<{ user: ClientUser; token: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          email,
          phone,
          password,
          pin,
          deviceFingerprint: getDeviceFingerprint(),
        }),
      });
      setSession(res.user, res.token);
      identifySocket(res.token);
      pushToast({
        title: isAdminClaim ? 'Treasury Admin Claimed' : 'Account Created',
        message: isAdminClaim
          ? 'Funding, Interest, and KSH 1T Treasury controls are now active.'
          : 'Funding and 15% Interest wallets provisioned.',
        tone: 'success',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">FloatLink Account Access</h2>
            <p className="mt-1 text-xs text-slate-500">
              Sign in, create a Kenyan wallet account, or claim Treasury Admin access.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setAuthModalOpen(false)}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close authentication modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => { setTab('login'); setError(null); }}
            className={`flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => { setTab('register'); setError(null); }}
            className={`flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === 'register' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Create Account
          </button>
          {!adminClaimed && (
            <button
              type="button"
              onClick={() => { setTab('claim_admin'); setError(null); }}
              className={`flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === 'claim_admin' ? 'bg-white text-teal-800 shadow-sm' : 'text-teal-700 hover:text-teal-900'
              }`}
            >
              Claim Admin
            </button>
          )}
        </div>

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}

        {tab === 'login' ? (
          <form onSubmit={handleLogin} className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Email or Phone Number</label>
              <input
                type="text"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="name@company.ke or +254712345678"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Password</label>
              <input
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="Enter password"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-60"
            >
              <KeyRound className="h-4 w-4" />
              {loading ? 'Signing in...' : 'Sign In'}
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => handleRegisterOrClaim(e, tab === 'claim_admin')} className="mt-4 space-y-3">
            {tab === 'claim_admin' && (
              <div className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-900">
                First-run setup: claim the sole Treasury Admin operator account to unlock KSH 1 Trillion float allocation and agent approvals.
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-700">Full Name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder={tab === 'claim_admin' ? 'Treasury Administrator' : 'Wanjiru Mwangi'}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Email Address</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="user@floatlink.ke"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Kenyan Phone</label>
                <input
                  type="text"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+254712345678"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Password (min 6 chars)</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Create password"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">4-Digit Transfer PIN</label>
                <input
                  type="password"
                  required
                  maxLength={4}
                  pattern="\d{4}"
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="e.g. 2540"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {tab === 'claim_admin' ? <ShieldCheck className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
              {loading
                ? 'Provisioning...'
                : tab === 'claim_admin'
                ? 'Claim Treasury Admin Account'
                : 'Create Account & Provision Wallets'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
