// Who is in an AI-referred visit, in the collector's memory only (tag-event-v1
// §What AllSight does on arrival, 05 §4.2). A visitor is
// HMAC-SHA256(daily salt, site ‖ IP ‖ User-Agent): the salt is random, made
// here each UTC day and never written anywhere, so even AllSight can't link a
// visitor across days, and nothing about them leaves this process: what is
// queued carries a random session id, never the hash, the IP or the agent.
//
// A page view an AI assistant referred starts a session; the visitor's next
// page views and key events join it until 30 minutes pass without one,
// another site sends them, or the UTC day ends (the salt changes, the map is
// cleared). One collector process in R1: with several, sessions would need a
// shared store, and a restart ends the visits in progress (their landings
// are already stored; later page views of those visits go uncounted).

import { createHmac, randomBytes, randomUUID } from "node:crypto";

export const SESSION_IDLE_MS = 30 * 60_000;

export type Session = { id: string; platform: string; lastAt: number };

export class VisitorSessions {
  #day = "";
  #salt = Buffer.alloc(0);
  #sessions = new Map<string, Session>();
  #max: number;

  constructor(maxSessions = 200_000) {
    this.#max = maxSessions;
  }

  #rotate(now: number) {
    const day = new Date(now).toISOString().slice(0, 10);
    if (day === this.#day) return;
    this.#day = day;
    this.#salt = randomBytes(32);
    this.#sessions.clear();
  }

  /** The visitor's key for today: never stored, never queued. */
  visitor(siteId: string, ip: string, ua: string, now = Date.now()): string {
    this.#rotate(now);
    return createHmac("sha256", this.#salt).update(`${siteId}\n${ip}\n${ua}`).digest("base64url");
  }

  /** The visitor's live session, or null when there is none or it has been idle too long. */
  live(visitor: string, now = Date.now()): Session | null {
    this.#rotate(now);
    const s = this.#sessions.get(visitor);
    if (!s) return null;
    if (now - s.lastAt > SESSION_IDLE_MS) {
      this.#sessions.delete(visitor);
      return null;
    }
    return s;
  }

  start(visitor: string, platform: string, now = Date.now()): Session {
    this.#rotate(now);
    if (this.#sessions.size >= this.#max) this.sweep(now);
    const s = { id: randomUUID(), platform, lastAt: now };
    this.#sessions.delete(visitor);
    this.#sessions.set(visitor, s);
    return s;
  }

  touch(session: Session, now = Date.now()) {
    session.lastAt = Math.max(session.lastAt, now);
  }

  end(visitor: string) {
    this.#sessions.delete(visitor);
  }

  /** Drops idle sessions; if that frees nothing, the oldest half. */
  sweep(now = Date.now()) {
    for (const [visitor, s] of this.#sessions) if (now - s.lastAt > SESSION_IDLE_MS) this.#sessions.delete(visitor);
    if (this.#sessions.size < this.#max) return;
    let drop = Math.floor(this.#sessions.size / 2);
    for (const visitor of this.#sessions.keys()) {
      if (drop-- <= 0) break;
      this.#sessions.delete(visitor);
    }
  }

  get size() {
    return this.#sessions.size;
  }
}
