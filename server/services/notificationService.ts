import type { Server as SocketIOServer } from 'socket.io';
import { db, generateId } from '../db.ts';
import type { KafkaEvent } from '../types.ts';
import { kafkaBus } from './kafkaBus.ts';

let ioInstance: SocketIOServer | null = null;
let initialized = false;

export function bindNotificationSocket(io: SocketIOServer): void {
  ioInstance = io;
}

function persistAndEmitNotification(params: {
  userId: string | null;
  channel: 'email' | 'sms' | 'in_app';
  topic: string;
  subject: string;
  body: string;
  metadata?: Record<string, unknown>;
}): void {
  const id = generateId('NTF');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO notifications (id, user_id, channel, kafka_topic, subject, body, status, attempts, metadata, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'sent', 1, ?, ?)
  `).run(id, params.userId, params.channel, params.topic, params.subject, params.body, JSON.stringify(params.metadata || {}), now);

  if (ioInstance && params.userId) {
    ioInstance.to(`user:${params.userId}`).emit('notification:new', {
      id,
      userId: params.userId,
      channel: params.channel,
      topic: params.topic,
      subject: params.subject,
      body: params.body,
      createdAt: now,
    });
  }
}

export function startNotificationKafkaListener(): void {
  if (initialized) return;
  initialized = true;

  // Transfer Completed -> Notify Receiver (Email) & Sender (Email + SMS)
  kafkaBus.subscribe('transfer.completed', 'notification-service', async (event: KafkaEvent<Record<string, unknown>>) => {
    const p = event.payload;
    const txRef = String(p.txRef || '');
    const amount = Number(p.amount || 0);
    const fee = Number(p.fee || 0);
    const senderId = String(p.senderId || '');
    const recipientId = String(p.recipientId || '');
    const senderName = String(p.senderName || '');
    const senderPhone = String(p.senderPhone || '');
    const recipientName = String(p.recipientName || '');
    const recipientPhone = String(p.recipientPhone || '');
    const senderRemaining = Number(p.senderRemaining || 0);

    // Receiver Email
    persistAndEmitNotification({
      userId: recipientId,
      channel: 'email',
      topic: event.topic,
      subject: `Funds Received: KES ${amount.toLocaleString('en-KE', { minimumFractionDigits: 2 })}`,
      body: `You received KES ${amount.toLocaleString('en-KE', { minimumFractionDigits: 2 })} from ${senderName} (${senderPhone}). Ref: ${txRef}. Time: ${event.timestamp}.`,
      metadata: { txRef, amount, senderId },
    });

    // Sender Email + SMS
    persistAndEmitNotification({
      userId: senderId,
      channel: 'email',
      topic: event.topic,
      subject: `Transfer Sent: KES ${amount.toLocaleString('en-KE', { minimumFractionDigits: 2 })}`,
      body: `Sent KES ${amount.toLocaleString('en-KE', { minimumFractionDigits: 2 })} to ${recipientName} (${recipientPhone}). Fee: KES ${fee.toFixed(2)}. New balance: KES ${senderRemaining.toLocaleString('en-KE', { minimumFractionDigits: 2 })}. Ref: ${txRef}.`,
      metadata: { txRef, amount, fee, recipientId },
    });

    persistAndEmitNotification({
      userId: senderId,
      channel: 'sms',
      topic: event.topic,
      subject: `SMS Alert: ${txRef}`,
      body: `${txRef} Confirmed. KES ${amount.toFixed(2)} sent to ${recipientName}. Fee KES ${fee.toFixed(2)}. Balance KES ${senderRemaining.toFixed(2)}.`,
      metadata: { txRef },
    });
  });

  // Deposit Completed -> Email Notification
  kafkaBus.subscribe('deposit.completed', 'notification-service', async (event: KafkaEvent<Record<string, unknown>>) => {
    const p = event.payload;
    const userId = String(p.userId || '');
    const amount = Number(p.amount || 0);
    const source = String(p.source || 'direct');
    const updatedBalance = Number(p.updatedBalance || 0);
    const txRef = String(p.txRef || '');

    persistAndEmitNotification({
      userId,
      channel: 'email',
      topic: event.topic,
      subject: `Deposit Confirmed: KES ${amount.toLocaleString('en-KE', { minimumFractionDigits: 2 })}`,
      body: `KES ${amount.toLocaleString('en-KE', { minimumFractionDigits: 2 })} deposited via ${source === 'agent' ? `Agent (${p.agentName || 'Verified Agent'})` : 'Direct Rail'}. Updated balance: KES ${updatedBalance.toLocaleString('en-KE', { minimumFractionDigits: 2 })}. Ref: ${txRef}.`,
      metadata: { txRef, source, amount },
    });
  });

  // Withdrawal Completed -> Email & SMS Notification
  kafkaBus.subscribe('withdrawal.completed', 'notification-service', async (event: KafkaEvent<Record<string, unknown>>) => {
    const p = event.payload;
    const userId = String(p.userId || '');
    const amount = Number(p.amount || 0);
    const fee = Number(p.fee || 0);
    const method = String(p.method || 'third_party');
    const remainingBalance = Number(p.remainingBalance || 0);
    const txRef = String(p.txRef || '');

    persistAndEmitNotification({
      userId,
      channel: 'email',
      topic: event.topic,
      subject: `Withdrawal Processed: KES ${amount.toLocaleString('en-KE', { minimumFractionDigits: 2 })}`,
      body: `Withdrew KES ${amount.toLocaleString('en-KE', { minimumFractionDigits: 2 })} via ${method === 'agent' ? 'FloatLink Agent (2% fee)' : 'Third-Party Rail (1% fee)'}. Fee: KES ${fee.toFixed(2)}. Remaining balance: KES ${remainingBalance.toLocaleString('en-KE', { minimumFractionDigits: 2 })}. Ref: ${txRef}.`,
      metadata: { txRef, method, amount, fee },
    });

    persistAndEmitNotification({
      userId,
      channel: 'sms',
      topic: event.topic,
      subject: `SMS Withdrawal: ${txRef}`,
      body: `${txRef} Confirmed. Withdrawn KES ${amount.toFixed(2)} (Fee KES ${fee.toFixed(2)}) via ${method}. Balance KES ${remainingBalance.toFixed(2)}.`,
      metadata: { txRef },
    });
  });

  // Interest Accrued -> In-app & Email Notification
  kafkaBus.subscribe('interest.accrued', 'notification-service', async (event: KafkaEvent<Record<string, unknown>>) => {
    const p = event.payload;
    const userId = String(p.userId || '');
    const interestAmount = Number(p.interestAmount || 0);
    const newBalance = Number(p.newBalance || 0);
    const days = Number(p.days || 1);

    persistAndEmitNotification({
      userId,
      channel: 'email',
      topic: event.topic,
      subject: `Interest Credited: +KES ${interestAmount.toFixed(2)}`,
      body: `Your 15% p.a. Interest Wallet accrued KES ${interestAmount.toFixed(2)} over ${days} day(s). New principal: KES ${newBalance.toLocaleString('en-KE', { minimumFractionDigits: 2 })}.`,
      metadata: { interestAmount, days },
    });
  });

  // Fraud Alert -> Notify User & Admin Monitoring
  kafkaBus.subscribe('fraud.alert', 'notification-service', async (event: KafkaEvent<Record<string, unknown>>) => {
    const p = event.payload;
    const userId = p.userId ? String(p.userId) : null;
    const rule = String(p.rule || 'Security Alert');
    const details = String(p.details || 'Blocked transaction activity detected.');

    if (userId) {
      persistAndEmitNotification({
        userId,
        channel: 'in_app',
        topic: event.topic,
        subject: `Security Hold: ${rule}`,
        body: details,
        metadata: { rule },
      });
    }

    if (ioInstance) {
      ioInstance.to('role:admin').emit('admin:fraud_alert', {
        id: event.id,
        userId,
        rule,
        details,
        timestamp: event.timestamp,
      });
    }
  });
}
