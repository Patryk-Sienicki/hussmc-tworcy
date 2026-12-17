import { MongoClient } from 'mongodb';
import { config } from './config.js';

export const client = new MongoClient(config.mongoUri);
export const db = client.db(config.mongoDb);

/**
 * Kolekcje wspólne z pluginem Velocity:
 *  players, users, creators, votes, link_codes, events, audit, meta, payouts
 * Kolekcje tylko strony:
 *  applications, tickets, messages, alerts, sessions
 */
export const col = {
  players: db.collection('players'),
  users: db.collection('users'),
  creators: db.collection('creators'),
  votes: db.collection('votes'),
  linkCodes: db.collection('link_codes'),
  events: db.collection('events'),
  audit: db.collection('audit'),
  meta: db.collection('meta'),
  payouts: db.collection('payouts'),
  applications: db.collection('applications'),
  tickets: db.collection('tickets'),
  messages: db.collection('messages'),
  alerts: db.collection('alerts'),
};

export async function connectDb() {
  await client.connect();
  await db.command({ ping: 1 });
  await Promise.all([
    col.linkCodes.createIndex({ createdAt: 1 }, { expireAfterSeconds: 300 }),
    col.linkCodes.createIndex({ userId: 1 }),
    col.events.createIndex({ processed: 1, createdAt: 1 }),
    col.applications.createIndex({ userId: 1, createdAt: -1 }),
    col.applications.createIndex({ status: 1 }),
    col.payouts.createIndex({ creator: 1, createdAt: -1 }),
    col.payouts.createIndex({ status: 1 }),
    col.tickets.createIndex({ discordChannelId: 1 }, { sparse: true }),
    col.tickets.createIndex({ userId: 1, createdAt: -1 }),
    col.messages.createIndex({ ticketId: 1, createdAt: 1 }),
    col.alerts.createIndex({ createdAt: -1 }),
    col.audit.createIndex({ createdAt: -1 }),
    col.votes.createIndex({ creator: 1, createdAt: -1 }),
    col.creators.createIndex({ userId: 1 }),
    col.users.createIndex({ mc: 1 }, { sparse: true }),
  ]);
}

export const num = (v) => (typeof v === 'number' ? v : Number(v ?? 0) || 0);
