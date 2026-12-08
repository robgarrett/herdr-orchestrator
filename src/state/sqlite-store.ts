/**
 * Persists versioned coordinator tasks, approvals, and fleet records in SQLite.
 * Uses atomic transactions for cross-process claims and validates database
 * ownership/schema before opening or migrating existing state.
 */

import { mkdir, open, lstat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Task } from "../coordinator/types.ts";
import type { ApprovalRecord } from "../coordinator/approval.ts";
import type { FleetRecord } from "../fleet/types.ts";
import type { CoordinatorStateStore, StateTransaction } from "./types.ts";

/** Versioned local SQLite state. BEGIN IMMEDIATE makes reservations/claims atomic across processes. */
export class SqliteStateStore implements CoordinatorStateStore {
  private readonly database: DatabaseSync;

  private constructor(path: string) {
    const db = new DatabaseSync(path);
    this.database = db;
    try {
      db.exec("PRAGMA busy_timeout = 5000;");
      db.exec("BEGIN IMMEDIATE");
      const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
      if (![0, 1, 2].includes(version)) throw new Error("Unsupported coordinator database schema version.");
      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[])
        .map((row) => row.name).sort();
      if ((version === 0 && tables.length > 0)
        || (version === 1 && JSON.stringify(tables) !== JSON.stringify(["approvals", "tasks"]))
        || (version === 2 && JSON.stringify(tables) !== JSON.stringify(["approvals", "fleets", "tasks"]))) {
        throw new Error("Refusing to initialize or modify an unrelated/corrupt database.");
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, record TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, record TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS fleets (id TEXT PRIMARY KEY, record TEXT NOT NULL);
        PRAGMA user_version = 2;
        COMMIT;
      `);
      db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* No transaction may have started. */ }
      db.close();
      throw error;
    }
  }

  static async open(path: string): Promise<SqliteStateStore> {
    const absolute = resolve(path);
    await mkdir(dirname(absolute), { recursive: true, mode: 0o700 });
    try {
      const file = await open(absolute, "ax", 0o600);
      await file.close();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const stat = await lstat(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Coordinator state must be a regular, non-symlink file.");
    return new SqliteStateStore(absolute);
  }

  async transaction<T>(callback: (transaction: StateTransaction) => T): Promise<T> {
    const db = this.database;
    let active = true;
    const check = (): void => { if (!active) throw new Error("State transaction is no longer active."); };
    const read = <V>(table: "tasks" | "approvals" | "fleets", id: string): V | undefined => {
      check();
      const row = db.prepare(`SELECT record FROM ${table} WHERE id = ?`).get(id) as { record: string } | undefined;
      return row ? JSON.parse(row.record) as V : undefined;
    };
    const list = <V>(table: "tasks" | "approvals"): V[] => {
      check();
      return (db.prepare(`SELECT record FROM ${table} ORDER BY rowid`).all() as { record: string }[])
        .map((row) => JSON.parse(row.record) as V);
    };
    const write = (table: "tasks" | "approvals" | "fleets", id: string, value: unknown): void => {
      check();
      db.prepare(`INSERT INTO ${table} (id, record) VALUES (?, ?)
        ON CONFLICT(id) DO UPDATE SET record = excluded.record`).run(id, JSON.stringify(value));
    };
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = callback({
        getTask: (id) => read<Task>("tasks", id),
        listTasks: (domain) => list<Task>("tasks").filter((task) => domain === undefined || task.domain === domain),
        saveTask: (task) => write("tasks", task.id, task),
        getApproval: (id) => read<ApprovalRecord>("approvals", id),
        listApprovals: () => list<ApprovalRecord>("approvals"),
        saveApproval: (record) => write("approvals", record.action.id, record),
        getFleet: (domain) => read<FleetRecord>("fleets", domain),
        saveFleet: (record) => write("fleets", record.domain, record),
      });
      if (result instanceof Promise) {
        void result.catch(() => {});
        throw new Error("State transactions must be synchronous.");
      }
      active = false;
      db.exec("COMMIT");
      return result;
    } catch (error) {
      active = false;
      db.exec("ROLLBACK");
      throw error;
    }
  }

  getTask(id: string): Promise<Task | undefined> {
    return this.transaction((tx) => tx.getTask(id));
  }

  listTasks(domain?: string): Promise<readonly Task[]> {
    return this.transaction((tx) => tx.listTasks(domain));
  }

  saveTask(task: Task): Promise<void> {
    return this.transaction((tx) => tx.saveTask(task));
  }

  close(): void { this.database.close(); }
}
