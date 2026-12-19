import { create } from 'zustand';

export type AppWorkspace = 'explorer' | 'user' | 'agent' | 'admin';

export interface ClientUser {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  role: 'user' | 'agent' | 'admin';
  status: 'active' | 'suspended' | 'pending';
  kycVerified: boolean;
  createdAt: string;
}

export interface ToastItem {
  id: string;
  title: string;
  message: string;
  tone: 'success' | 'error' | 'info';
}

interface AuthState {
  user: ClientUser | null;
  token: string | null;
  workspace: AppWorkspace;
  authModalOpen: boolean;
  socketConnected: boolean;
  toasts: ToastItem[];
  setSession: (user: ClientUser, token: string) => void;
  clearSession: () => void;
  setWorkspace: (workspace: AppWorkspace) => void;
  setAuthModalOpen: (open: boolean) => void;
  setSocketConnected: (connected: boolean) => void;
  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
  dismissToast: (id: string) => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  token: null,
  workspace: 'explorer',
  authModalOpen: false,
  socketConnected: false,
  toasts: [],
  setSession: (user, token) =>
    set((state) => ({
      user,
      token,
      authModalOpen: false,
      workspace: state.workspace === 'explorer' ? (user.role === 'admin' ? 'admin' : 'user') : state.workspace,
    })),
  clearSession: () => set({ user: null, token: null, workspace: 'explorer' }),
  setWorkspace: (workspace) => set({ workspace }),
  setAuthModalOpen: (authModalOpen) => set({ authModalOpen }),
  setSocketConnected: (socketConnected) => set({ socketConnected }),
  pushToast: (toast) =>
    set((state) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      return { toasts: [...state.toasts.slice(-3), { ...toast, id }] };
    }),
  dismissToast: (id) =>
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
}));
