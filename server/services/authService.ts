import crypto from 'crypto';
import { db, generateId, hashSecret, sha256, verifySecret } from '../db.ts';
import type { AuthUser, UserRole } from '../types.ts';
import { kafkaBus } from './kafkaBus.ts';

function mapUserRow(row: {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  role: UserRole;
  status: 'active' | 'suspended' | 'pending';
  kyc_verified: number;
  created_at: string;
}): AuthUser {
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    status: row.status,
    kycVerified: Boolean(row.kyc_verified),
    createdAt: row.created_at,
  };
}

export function hasClaimedAdmin(): boolean {
  const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
  return Boolean(admin);
}

export function createUserAccount(params: {
  fullName: string;
  email: string;
  phone: string;
  password: string;
  pin: string;
  role?: UserRole;
  deviceFingerprint?: string;
}): AuthUser {
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanPhone = params.phone.replace(/\s+/g, '');

  if (!params.fullName.trim() || !cleanEmail.includes('@') || !/^\+?\d{9,15}$/.test(cleanPhone)) {
    throw new Error('Provide a valid full name, email address, and Kenyan phone number (e.g. +254712345678).');
  }
  if (params.password.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }
  if (!/^\d{4}$/.test(params.pin)) {
    throw new Error('Transaction PIN must be exactly 4 digits.');
  }

  const dup = db.prepare('SELECT id FROM users WHERE LOWER(email) = ? OR phone = ?').get(cleanEmail, cleanPhone);
  if (dup) {
    throw new Error('An account with that email or phone number already exists.');
  }

  const userId = generateId('USR');
  const fWalId = generateId('WAL_F');
  const iWalId = generateId('WAL_I');
  const now = new Date().toISOString();
  const role: UserRole = params.role === 'admin' ? 'admin' : 'user';

  db.transaction(() => {
    db.prepare(`
      INSERT INTO users (id, full_name, email, phone, role, status, password_hash, pin_hash, kyc_verified, device_fingerprint, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?, 0, ?, ?, ?)
    `).run(userId, params.fullName.trim(), cleanEmail, cleanPhone, role, hashSecret(params.password), hashSecret(params.pin), params.deviceFingerprint || null, now, now);

    db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, ?, 'funding', 'KES', 0, 'active', ?)`)
      .run(fWalId, userId, now);
    db.prepare(`INSERT INTO funding_wallets (wallet_id, user_id, available_balance, locked_balance, daily_transferred, daily_withdrawn, last_limit_reset, updated_at) VALUES (?, ?, 0, 0, 0, 0, ?, ?)`)
      .run(fWalId, userId, now.slice(0, 10), now);

    db.prepare(`INSERT INTO wallets (id, user_id, wallet_type, currency, balance, status, created_at) VALUES (?, ?, 'interest', 'KES', 0, 'active', ?)`)
      .run(iWalId, userId, now);
    db.prepare(`INSERT INTO interest_wallets (wallet_id, user_id, principal_balance, accrued_interest, annual_rate, last_accrual_at, updated_at) VALUES (?, ?, 0, 0, 0.15, ?, ?)`)
      .run(iWalId, userId, now, now);
  })();

  kafkaBus.publish('wallet.created', {
    userId,
    fundingWalletId: fWalId,
    interestWalletId: iWalId,
    role,
  });

  return {
    id: userId,
    fullName: params.fullName.trim(),
    email: cleanEmail,
    phone: cleanPhone,
    role,
    status: 'active',
    kycVerified: false,
    createdAt: now,
  };
}

export function authenticateUser(identifier: string, password: string, deviceFingerprint?: string, ipAddress?: string): {
  user: AuthUser;
  token: string;
} {
  const clean = identifier.trim();
  const row = db
    .prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?) OR phone = ? LIMIT 1')
    .get(clean, clean.replace(/\s+/g, '')) as
    | {
        id: string;
        full_name: string;
        email: string;
        phone: string;
        role: UserRole;
        status: 'active' | 'suspended' | 'pending';
        password_hash: string;
        kyc_verified: number;
        created_at: string;
      }
    | undefined;

  if (!row || row.password_hash === 'SEED_COUNTERPARTY_LOCKED') {
    throw new Error('Invalid credentials.');
  }
  if (!verifySecret(password, row.password_hash)) {
    throw new Error('Invalid credentials.');
  }
  if (row.status === 'suspended') {
    throw new Error('Account is suspended. Contact FloatLink compliance.');
  }

  const token = issueSession(row.id, deviceFingerprint, ipAddress);
  return { user: mapUserRow(row), token };
}

export function issueSession(userId: string, deviceFingerprint?: string, ipAddress?: string): string {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256(token);
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 24 * 60 * 60_000).toISOString();

  db.prepare(`
    INSERT INTO sessions (id, user_id, token_hash, device_fingerprint, ip_address, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(generateId('SES'), userId, tokenHash, deviceFingerprint || null, ipAddress || null, expires, now.toISOString());

  return token;
}

export function getUserFromToken(token: string | undefined): AuthUser | null {
  if (!token) return null;
  const tokenHash = sha256(token);
  const row = db
    .prepare(`
      SELECT u.id, u.full_name, u.email, u.phone, u.role, u.status, u.kyc_verified, u.created_at, s.expires_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
      LIMIT 1
    `)
    .get(tokenHash) as
    | {
        id: string;
        full_name: string;
        email: string;
        phone: string;
        role: UserRole;
        status: 'active' | 'suspended' | 'pending';
        kyc_verified: number;
        created_at: string;
        expires_at: string;
      }
    | undefined;

  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  return mapUserRow(row);
}

export function revokeSession(token: string | undefined): void {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}
