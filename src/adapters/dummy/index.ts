/**
 * A local, persistent simulated agent. It never runs tools or contacts a model.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, openSync, closeSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  AgentAdapter, AgentCapabilities, AgentEvent, AgentMessage, AgentSession, AgentStatus,
  CreateSessionOptions, MessagePage, MessageQuery, PromptOutcome, PromptReceipt,
} from "../types.ts";

interface RecordData {
  session: AgentSession;
  title: string;
  status: AgentStatus;
  messages: AgentMessage[];
  outcomes: Record<string, { createdAt: number; outcome: PromptOutcome }>;
  active?: string;
}

export function dummyStatePath(): string {
  return resolve(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "herdr-orchestrator/dummy.sqlite");
}

export class DummyAdapter implements AgentAdapter {
  readonly id = "dummy";
  readonly displayName = "Dummy";
  readonly path: string;
  constructor(path = dummyStatePath()) { this.path = resolve(path); }

  capabilities(): AgentCapabilities {
    return { createSession: true, resumeSession: true, sendPrompt: true, getStatus: true,
      getMessages: true, interrupt: true, events: true, renameSession: true };
  }

  private database(): DatabaseSync {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    try { closeSync(openSync(this.path, "ax", 0o600)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const stat = lstatSync(this.path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Dummy state must be a regular, non-symlink file.");
    const db = new DatabaseSync(this.path);
    try {
      db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
      const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map(row => row.name);
      if ((version === 0 && tables.length !== 0) || (version === 1 && JSON.stringify(tables) !== JSON.stringify(["events", "sessions"])) || (version !== 0 && version !== 1)) {
        throw new Error("Unsupported or unrelated dummy database.");
      }
      db.exec("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, data TEXT NOT NULL); PRAGMA user_version = 1; COMMIT");
      return db;
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* No transaction was started. */ }
      db.close();
      throw error;
    }
  }

  private transaction<T>(fn: (db: DatabaseSync) => T): T {
    const db = this.database();
    try {
      db.exec("BEGIN IMMEDIATE");
      try { const result = fn(db); db.exec("COMMIT"); return result; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    } finally { db.close(); }
  }

  private read(db: DatabaseSync, session: AgentSession): RecordData {
    if (session.adapterId !== this.id || !/^dummy_[a-f0-9]{24}$/.test(session.sessionId)
      || !isAbsolute(session.directory) || session.connectionId !== this.authority()) throw new Error("Invalid dummy session identity.");
    const row = db.prepare("SELECT data FROM sessions WHERE id = ?").get(session.sessionId) as { data: string } | undefined;
    if (!row) throw new Error("Dummy session not found.");
    const record = JSON.parse(row.data) as RecordData;
    if (record.session.adapterId !== session.adapterId || record.session.sessionId !== session.sessionId
      || record.session.directory !== session.directory || record.session.connectionId !== session.connectionId) throw new Error("Dummy session identity does not match.");
    return record;
  }

  private authority(): string { return `dummy:${this.path}`; }
  private save(db: DatabaseSync, record: RecordData): void {
    db.prepare("INSERT INTO sessions (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data")
      .run(record.session.sessionId, JSON.stringify(record));
  }
  private event(db: DatabaseSync, record: RecordData, event: AgentEvent): void {
    db.prepare("INSERT INTO events (session, data) VALUES (?, ?)").run(record.session.sessionId, JSON.stringify(event));
  }
  private message(db: DatabaseSync, record: RecordData, role: AgentMessage["role"], text: string, id = randomUUID()): void {
    const message = { id, role, text, createdAt: new Date().toISOString() };
    record.messages.push(message);
    this.event(db, record, { type: "message", message });
  }
  private status(db: DatabaseSync, record: RecordData, status: AgentStatus): void {
    record.status = status;
    this.event(db, record, { type: "status", status });
  }

  async createSession(options: CreateSessionOptions): Promise<AgentSession> {
    if (!isAbsolute(options.directory) || options.directory.includes("\0")) throw new Error("Dummy requires an absolute working directory.");
    const session: AgentSession = { adapterId: this.id, sessionId: `dummy_${randomUUID().replaceAll("-", "").slice(0, 24)}`, directory: normalize(options.directory), connectionId: this.authority() };
    this.transaction(db => {
      const record: RecordData = { session, title: options.title?.trim() || "Dummy", status: { state: "idle" }, messages: [], outcomes: {} };
      if (options.instructions !== undefined) this.message(db, record, "system", options.instructions);
      this.save(db, record);
    });
    return session;
  }
  async attachSession(sessionId: string, directory: string): Promise<AgentSession> {
    const session: AgentSession = { adapterId: this.id, sessionId, directory: normalize(directory), connectionId: this.authority() };
    return this.transaction(db => this.read(db, session).session);
  }
  async resumeSession(session: AgentSession): Promise<void> { this.transaction(db => { this.read(db, session); }); }
  async renameSession(sessionId: string, title: string): Promise<AgentSession> {
    if (!/^dummy_[a-f0-9]{24}$/.test(sessionId) || !title.trim() || title.trim().length > 120 || /[\x00-\x1f\x7f]/.test(title)) throw new Error("Invalid dummy session ID or title.");
    return this.transaction(db => {
      const row = db.prepare("SELECT data FROM sessions WHERE id = ?").get(sessionId) as { data: string } | undefined;
      if (!row) throw new Error("Dummy session not found.");
      const record = JSON.parse(row.data) as RecordData;
      this.read(db, record.session);
      record.title = title.trim();
      this.save(db, record);
      return record.session;
    });
  }
  async title(session: AgentSession): Promise<string> { return this.transaction(db => this.read(db, session).title); }

  async sendPrompt(session: AgentSession, prompt: string): Promise<PromptReceipt> {
    if (!prompt.trim() || prompt.includes("\0")) throw new Error("A non-empty dummy prompt without NUL characters is required.");
    return this.transaction(db => {
      const record = this.read(db, session);
      if (record.active) throw new Error("Dummy session is already working or blocked.");
      const receipt = { id: randomUUID(), createdAt: Date.now() };
      const command = prompt.split("\n", 1)[0];
      this.message(db, record, "user", prompt, receipt.id);
      this.status(db, record, { state: "working" });
      record.outcomes[receipt.id] = { createdAt: receipt.createdAt, outcome: "pending" };
      if (command === "/work") {
        record.active = receipt.id;
      } else if (command === "/block permission" || command === "/block question") {
        const reason = command.endsWith("permission") ? "permission" : "question";
        record.active = receipt.id;
        this.status(db, record, { state: "blocked", reason, message: "Simulated request", pendingRequests: [{ category: reason, summary: "Simulated request" }] });
      } else if (command === "/fail") {
        record.outcomes[receipt.id]!.outcome = "failed";
        this.status(db, record, { state: "error", message: "Simulated failure" });
      } else {
        this.message(db, record, "assistant", prompt);
        record.outcomes[receipt.id]!.outcome = "succeeded";
        this.status(db, record, { state: "idle" });
      }
      this.save(db, record);
      return receipt;
    });
  }
  async getPromptOutcome(session: AgentSession, receipt: PromptReceipt): Promise<PromptOutcome> {
    if (!receipt.id || !Number.isFinite(receipt.createdAt)) throw new Error("Invalid prompt receipt.");
    return this.transaction(db => {
      const outcome = this.read(db, session).outcomes[receipt.id];
      return outcome?.createdAt === receipt.createdAt ? outcome.outcome : "unknown";
    });
  }
  async getStatus(session: AgentSession): Promise<AgentStatus> { return this.transaction(db => this.read(db, session).status); }
  async getMessages(session: AgentSession, query: MessageQuery = {}): Promise<MessagePage> {
    const limit = query.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("Message limit must be between 1 and 500.");
    let offset = 0;
    if (query.cursor !== undefined) {
      try {
        const cursor = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")) as { id: string; authority: string; offset: number };
        if (cursor.id !== session.sessionId || cursor.authority !== session.connectionId || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) throw new Error("Invalid cursor.");
        offset = cursor.offset;
      } catch { throw new Error("Invalid dummy message cursor."); }
    }
    return this.transaction(db => {
      const messages = this.read(db, session).messages;
      const page = messages.slice(offset, offset + limit);
      const next = offset + page.length;
      return { messages: page, ...(next < messages.length ? { nextCursor: Buffer.from(JSON.stringify({ id: session.sessionId, authority: session.connectionId, offset: next })).toString("base64url") } : {}) };
    });
  }
  async complete(session: AgentSession): Promise<void> {
    this.transaction(db => {
      const record = this.read(db, session);
      if (!record.active) throw new Error("Dummy session has no pending work.");
      this.message(db, record, "assistant", "Simulated work completed.");
      record.outcomes[record.active]!.outcome = "succeeded";
      delete record.active;
      this.status(db, record, { state: "idle" });
      this.save(db, record);
    });
  }
  async interrupt(session: AgentSession): Promise<void> {
    this.transaction(db => {
      const record = this.read(db, session);
      if (record.active) { record.outcomes[record.active]!.outcome = "interrupted"; delete record.active; }
      this.status(db, record, { state: "idle" });
      this.save(db, record);
    });
  }
  async *watch(session: AgentSession, signal: AbortSignal): AsyncIterable<AgentEvent> {
    let sequence = this.transaction(db => {
      this.read(db, session);
      return (db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM events").get() as { seq: number }).seq;
    });
    yield { type: "status", status: await this.getStatus(session) };
    while (!signal.aborted) {
      const events = this.transaction(db => {
        this.read(db, session);
        return db.prepare("SELECT seq, data FROM events WHERE session = ? AND seq > ? ORDER BY seq").all(session.sessionId, sequence) as { seq: number; data: string }[];
      });
      for (const event of events) { sequence = event.seq; yield JSON.parse(event.data) as AgentEvent; }
      try { await sleep(100, undefined, { signal }); }
      catch (error) { if (!signal.aborted) throw error; }
    }
  }
}
