export type UserRole = 'user' | 'agent' | 'admin';
export type AccountStatus = 'active' | 'suspended' | 'pending';

export type KafkaTopic =
  | 'wallet.created'
  | 'transfer.initiated'
  | 'transfer.completed'
  | 'deposit.completed'
  | 'withdrawal.completed'
  | 'interest.accrued'
  | 'agent.cash_in'
  | 'agent.cash_out'
  | 'agent.float.purchase'
  | 'agent.float.transfer'
  | 'fee.deducted'
  | 'fraud.alert'
  | 'transaction.created'
  | 'transaction.completed'
  | 'transaction.failed';

export interface KafkaEvent<T = Record<string, unknown>> {
  id: string;
  topic: KafkaTopic;
  timestamp: string;
  correlationId: string;
  payload: T;
}

export interface WorkflowStepTrace {
  step: string;
  status: 'completed' | 'failed' | 'compensated';
  timestamp: string;
  detail?: string;
}

export interface PublicExplorerTransaction {
  id: string;
  txRef: string;
  category: 'p2p_transfer' | 'agent_deposit' | 'agent_withdrawal' | 'direct_deposit' | 'third_party_withdrawal' | 'float_operation';
  senderLabel: string;
  receiverLabel: string;
  senderId?: string | null;
  receiverId?: string | null;
  agentName?: string | null;
  amount: number;
  fee: number;
  currency: string;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'rolled_back';
  orbitHash: string;
  prevHash: string;
  timestamp: string;
  searchTokens: string;
}

export interface AuthUser {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  role: UserRole;
  status: AccountStatus;
  kycVerified: boolean;
  createdAt: string;
}

export interface WalletOverview {
  fundingWalletId: string;
  interestWalletId: string;
  fundingBalance: number;
  lockedBalance: number;
  interestBalance: number;
  accruedInterest: number;
  annualRate: number;
  dailyTransferred: number;
  dailyWithdrawn: number;
  dailyLimit: number;
  agentProfile?: {
    id: string;
    agentCode: string;
    businessName: string;
    county: string;
    status: string;
    floatBalance: number;
    commissionBalance: number;
    totalCommissionEarned: number;
  } | null;
  agentApplication?: {
    id: string;
    businessName: string;
    county: string;
    status: string;
    createdAt: string;
  } | null;
}
