import React, { useEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Globe, Wallet, Store, Landmark, LogOut, LogIn, X } from 'lucide-react';
import { AdminWorkspace } from './components/AdminWorkspace.tsx';
import { AgentWorkspace } from './components/AgentWorkspace.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { ExplorerWorkspace } from './components/ExplorerWorkspace.tsx';
import { UserWorkspace } from './components/UserWorkspace.tsx';
import { apiRequest } from './lib/api.ts';
import { getSocket } from './lib/socket.ts';
import { useAuthStore, type AppWorkspace } from './store/useAuthStore.ts';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: false,
    },
  },
});

const NAV_ITEMS: Array<{ id: AppWorkspace; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'explorer', label: 'Explorer', icon: Globe },
  { id: 'user', label: 'User Wallet', icon: Wallet },
  { id: 'agent', label: 'Agent Desk', icon: Store },
  { id: 'admin', label: 'Admin Treasury', icon: Landmark },
];

function FloatLinkShell() {
  const { user, workspace, setWorkspace, setAuthModalOpen, clearSession, toasts, dismissToast, pushToast } =
    useAuthStore();

  useEffect(() => {
    const socket = getSocket();
    const onNotification = (payload: { subject: string; body: string }) => {
      pushToast({ title: payload.subject, message: payload.body, tone: 'info' });
    };
    socket.on('notification:new', onNotification);
    return () => {
      socket.off('notification:new', onNotification);
    };
  }, [pushToast]);

  async function handleSignOut() {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on logout
    }
    clearSession();
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900">
      {/* Three-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-4 py-3.5 sm:px-6">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => setWorkspace('explorer')}
            className="font-display whitespace-nowrap shrink-0 text-lg font-bold tracking-tight text-slate-900"
          >
            FloatLink
          </button>

          {/* Zone 2: 4 concise single-line text nav links */}
          <nav className="hidden items-center gap-6 md:flex" aria-label="Primary workspaces">
            {NAV_ITEMS.map((item) => {
              const active = workspace === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setWorkspace(item.id)}
                  className={`whitespace-nowrap shrink-0 border-b-2 py-1 text-sm font-medium transition-colors ${
                    active
                      ? 'border-teal-700 text-teal-800'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single primary action */}
          <div className="flex shrink-0 items-center gap-3">
            {user ? (
              <button
                type="button"
                onClick={handleSignOut}
                className="flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign Out ({user.fullName.split(' ')[0]})</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>Sign In / Register</span>
              </button>
            )}
          </div>
        </div>

        {/* Mobile Nav Strip */}
        <div className="flex gap-1 overflow-x-auto border-t border-slate-100 px-4 py-2 md:hidden">
          {NAV_ITEMS.map((item) => {
            const active = workspace === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setWorkspace(item.id)}
                className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium ${
                  active ? 'bg-teal-700 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </header>

      {/* Main Layout */}
      <div className="mx-auto flex max-w-7xl gap-6 px-4 py-6 sm:px-6">
        {/* Desktop Sidebar */}
        <aside className="hidden w-56 shrink-0 lg:block">
          <div className="sticky top-20 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = workspace === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setWorkspace(item.id)}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors ${
                    active
                      ? 'bg-white text-teal-800 shadow-xs ring-1 ring-slate-200'
                      : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}

            {user && (
              <div className="mt-6 rounded-xl border border-slate-200 bg-white p-3.5 text-xs">
                <p className="font-semibold text-slate-900 truncate">{user.fullName}</p>
                <p className="mt-0.5 font-mono text-[11px] text-slate-500">{user.phone}</p>
                <p className="mt-1.5 text-[11px] text-slate-600">
                  Role: <strong className="uppercase text-teal-800">{user.role}</strong>
                </p>
              </div>
            )}
          </div>
        </aside>

        {/* Active Workspace Viewport */}
        <main className="min-w-0 flex-1">
          {workspace === 'explorer' && <ExplorerWorkspace />}
          {workspace === 'user' && <UserWorkspace />}
          {workspace === 'agent' && <AgentWorkspace />}
          {workspace === 'admin' && <AdminWorkspace />}
        </main>
      </div>

      {/* Live Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`flex items-start justify-between gap-3 rounded-xl border bg-white p-3.5 shadow-lg ${
                t.tone === 'error'
                  ? 'border-red-200'
                  : t.tone === 'success'
                  ? 'border-emerald-200'
                  : 'border-slate-200'
              }`}
            >
              <div className="min-w-0">
                <p
                  className={`text-xs font-semibold ${
                    t.tone === 'error'
                      ? 'text-red-800'
                      : t.tone === 'success'
                      ? 'text-emerald-800'
                      : 'text-slate-900'
                  }`}
                >
                  {t.title}
                </p>
                <p className="mt-0.5 text-xs text-slate-600">{t.message}</p>
              </div>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                className="shrink-0 text-slate-400 hover:text-slate-700"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <AuthModal />
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <FloatLinkShell />
    </QueryClientProvider>
  );
}
