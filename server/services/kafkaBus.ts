import crypto from 'crypto';
import { EventEmitter } from 'events';
import type { KafkaEvent, KafkaTopic } from '../types.ts';

type KafkaHandler<T = Record<string, unknown>> = (event: KafkaEvent<T>) => Promise<void> | void;

class KafkaEventBroker {
  private emitter = new EventEmitter();
  private recentEvents: KafkaEvent[] = [];
  private readonly maxRecent = 250;

  constructor() {
    this.emitter.setMaxListeners(50);
  }

  publish<T = Record<string, unknown>>(topic: KafkaTopic, payload: T, correlationId?: string): KafkaEvent<T> {
    const event: KafkaEvent<T> = {
      id: `KFK_${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
      topic,
      timestamp: new Date().toISOString(),
      correlationId: correlationId || crypto.randomBytes(4).toString('hex'),
      payload,
    };

    this.recentEvents.unshift(event as KafkaEvent);
    if (this.recentEvents.length > this.maxRecent) {
      this.recentEvents.pop();
    }

    // Deliver asynchronously like a real Kafka consumer group
    setImmediate(() => {
      this.emitter.emit(topic, event);
      this.emitter.emit('*', event);
    });

    return event;
  }

  subscribe<T = Record<string, unknown>>(
    topic: KafkaTopic | '*',
    consumerGroup: string,
    handler: KafkaHandler<T>,
    maxRetries = 3
  ): () => void {
    const wrapped = async (event: KafkaEvent<T>) => {
      let attempt = 0;
      while (attempt < maxRetries) {
        try {
          await handler(event);
          return;
        } catch (err) {
          attempt += 1;
          if (attempt >= maxRetries) {
            console.error(`[Kafka:${consumerGroup}] Failed processing ${event.topic} (${event.id}) after ${attempt} attempts:`, err);
            return;
          }
          await new Promise((r) => setTimeout(r, 150 * Math.pow(2, attempt - 1)));
        }
      }
    };

    this.emitter.on(topic, wrapped);
    return () => this.emitter.off(topic, wrapped);
  }

  getRecentEvents(limit = 50): KafkaEvent[] {
    return this.recentEvents.slice(0, limit);
  }
}

export const kafkaBus = new KafkaEventBroker();
