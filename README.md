

# 🚀 FloatLink

## Digital Wallet, Agent Banking & Interest Savings Infrastructure for Africa

FloatLink is a next-generation fintech platform designed to provide digital financial services through a scalable wallet, agent banking, savings, and real-time payment ecosystem.

Built for Kenya and Africa, FloatLink combines **digital wallets, agent networks, interest-bearing savings, real-time payments, financial ledger infrastructure, and decentralized transaction transparency** into one financial operating system.

The platform is designed using **event-driven microservices, workflow orchestration, real-time processing, and financial-grade accounting architecture** to support millions of users.

---

# 🌍 Vision

To build Africa's most scalable digital financial infrastructure that enables:

- Instant payments
- Digital savings
- Agent-powered financial access
- Affordable transactions
- Transparent financial operations
- Financial inclusion at scale

---

# ✨ Core Features

## 💳 Digital Wallet System

Every user receives:

- Funding Wallet
- Interest Savings Wallet
- Real-time balance updates
- Transaction history
- Wallet-to-wallet transfers

### Interest Savings Engine

Users can move funds between:

Funding Wallet ↔ Interest Wallet

Interest wallet provides:

- 15% annual interest
- Daily interest accrual
- Automated compound interest calculation

Formula:

A = P(1 + r/365)^d

---

# 💸 Instant Money Transfer System

Users can send money using:

- Phone number
- Email
- User ID
- QR Code

Features:

✅ Instant settlement  
✅ Transaction PIN confirmation  
✅ Recipient verification  
✅ Transfer notifications  
✅ Real-time balance updates  
✅ Fraud validation  

Security rules:

- No self transfers
- No zero-value transactions
- Balance verification before execution
- Daily transaction limits

---

# 🏦 Agent Banking Network

FloatLink enables users to become financial agents.

Agents can:

- Buy float
- Perform cash-in
- Perform cash-out
- Earn commissions
- Manage liquidity
- Track performance

---

## Agent Registration Flow

User Application | ↓ KSH 5,000 Registration Fee | ↓ Admin Approval | ↓ Purchase KSH 50,000 Minimum Float | ↓ Agent Activation

Agent requirements:

- Completed KYC
- Registration fee paid
- Minimum float purchased

---

# 💰 Float Economy

FloatLink operates a controlled liquidity system.

## Maximum System Float

KSH 1 Trillion

Agents receive incentives through discounted float purchasing.

Example:

Agent purchases: KSH 100,000 Float

Pays: KSH 90,000

Receives: KSH 100,000 Float

Benefits:

- Platform revenue generation
- Controlled liquidity expansion
- Agent incentives

---

# 💵 Transaction Fees

## Transfer Fees

| Amount | Fee |
|---|---|
| KSH 1 - 100 | KSH 0.1 |
| KSH 101 - 1,000 | KSH 1 |
| KSH 1,001 - 10,000 | KSH 10 |
| KSH 10,001 - 100,000 | KSH 100 |
| KSH 100,001 - 1,000,000 | KSH 1,000 |

---

## Withdrawal Fees

Agent withdrawal:

2%

Third-party withdrawal:

1%

---

# 🔎 FloatLink Explorer

A blockchain-style public transaction explorer.

Users can view:

- User transfers
- Agent deposits
- Agent withdrawals
- Transaction status
- Transaction IDs
- Real-time activity

Features:

- Live transaction feed
- Transaction search
- Analytics dashboard
- Semantic AI search

Powered by:

- Redis
- Qdrant
- OrbitDB
- Socket.IO
- Kafka

---

# 🏗️ System Architecture

FloatLink uses a production-grade distributed architecture.

## Architecture Principles

- Microservices
- Event-driven systems
- Financial-grade ledger
- Workflow orchestration
- Real-time communication
- Horizontal scalability

---

# ⚙️ Technology Stack

## Frontend

- React + TypeScript
- Tailwind CSS
- Zustand
- React Query
- Socket.IO Client


## Backend

- Node.js
- Fastify API Gateway
- Express Services
- Socket.IO


## Event Infrastructure

- Apache Kafka
- Temporal Workflow Engine
- BullMQ
- Redis
- libp2p


## Database

- Supabase PostgreSQL
- Supabase Auth
- Row Level Security
- Real-time subscriptions

---

# 🔄 Event Driven Architecture

All financial activities generate events.

Kafka Topics:

wallet.created

transfer.initiated

transfer.completed

deposit.completed

withdrawal.completed

interest.accrued

agent.cash_in

agent.cash_out

agent.float.purchase

agent.float.transfer

fee.deducted

fraud.alert

---

# 🔁 Transaction Workflow

Every transaction follows:

Request | ↓ Identity Verification | ↓ Balance Validation | ↓ Lock Funds | ↓ Execute Transaction | ↓ Update Ledger | ↓ Publish Kafka Event | ↓ Send Notification | ↓ Confirm Completion

Powered by Temporal workflows:

- Retry handling
- Rollback recovery
- Failure compensation
- Audit logging

---

# 📚 Double Entry Ledger System

FloatLink never directly modifies wallet balances.

Every transaction creates:

Debit Entry

- 

Credit Entry

All balances are derived from the financial ledger.

---

# 🗄️ Database Schema

Main tables:

users

wallets

funding_wallets

interest_wallets

transactions

ledger_entries

transfers

scheduled_transfers

agents

agent_applications

agent_float

float_purchases

deposits

withdrawals

interest_logs

notifications

audit_logs

fraud_logs

fees

---

# 📱 Applications

FloatLink consists of three applications.

---

## 👤 User Application

Features:

- Wallet dashboard
- Send money
- Receive payments
- Savings wallet
- Interest tracking
- Transaction history
- Agent application

---

## 🧑‍💼 Agent Application

Features:

- Float management
- Cash-in
- Cash-out
- Commission tracking
- Performance dashboard
- Transaction history

---

## 🛡️ Admin Dashboard

Features:

- User management
- Agent approvals
- Treasury management
- Float allocation
- Fraud monitoring
- Revenue analytics
- Transaction monitoring

Only authorized admins can:

- Manage treasury funds
- Approve agents
- Control system liquidity

---

# ⏰ Scheduled Transactions

Powered by BullMQ.

Supports:

- Scheduled transfers
- Recurring payments
- Delayed transactions
- Automatic retries
- Dead-letter queues

---

# 🔐 Security

FloatLink includes:

- Supabase JWT authentication
- OTP verification
- Transaction PIN
- Device fingerprinting
- Rate limiting
- Fraud detection
- Session tracking
- Data encryption

---

# ⚡ Real-Time Features

Powered by Socket.IO:

- Live balances
- Instant transaction updates
- Agent activity monitoring
- Notifications
- Admin monitoring

---

# 🧩 Microservices

Services:

Auth Service

Wallet Service

Transfer Service

Ledger Service

Agent Service

Interest Service

Notification Service

Fraud Detection Service

Scheduling Service

---

# 📈 Scalability Goals

Designed to support:

✅ Millions of users  
✅ High transaction throughput  
✅ Multi-region deployment  
✅ Fault tolerance  
✅ Horizontal scaling  

---

# 🚀 Future Expansion

FloatLink is designed for expansion across Africa with support for:

- Multiple currencies
- Cross-border payments
- Digital banking APIs
- Merchant payments
- AI fraud detection
- Open banking integrations

---

# 🤝 Contribution

Contributions are welcome.

Developers, fintech builders, and financial infrastructure innovators can contribute to building the future of African digital finance.

---

# 📄 License

MIT License

---

# 🌍 Built for Africa

**FloatLink — Connecting People, Agents, and Digital Finance.**

