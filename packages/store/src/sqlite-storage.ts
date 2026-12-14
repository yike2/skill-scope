import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { StorageAdapter } from '@skill-scope/core';
import type { GradeOutput } from '@skill-scope/grader';

/** The SQLite storage adapter, with the grading lock of its database (docs/tech/store.md 3). */
export interface SqliteStorage extends StorageAdapter {
  /** Takes the grading lock of this database (1.7). `false` when a live process holds it. Throws on SQL errors. */
  acquireGradingLock(): boolean;
  /** Releases the grading lock if this process holds it. */
  releaseGradingLock(): void;
  /** Every saved output whose Session id is not marked uploaded to `server`, ordered by Session id. */
  listNotUploaded(server: string): Promise<GradeOutput[]>;
  /** Marks these Session ids uploaded to `server`. Ids already marked stay marked. */
  markUploaded(server: string, sessionIds: string[]): Promise<void>;
  close(): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS grade_outputs (
  session_id TEXT PRIMARY KEY,
  output     TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS grading_lock (
  id  INTEGER PRIMARY KEY CHECK (id = 1),
  pid INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS uploaded_outputs (
  server     TEXT NOT NULL,
  session_id TEXT NOT NULL,
  PRIMARY KEY (server, session_id)
) STRICT;
`;

/** Opens (and creates when missing) the SQLite store at `path`. Throws when it cannot. */
export function openSqliteStorage(path: string): SqliteStorage {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Created with mode 0600 before SQLite opens it; the mode applies only to a new file.
  closeSync(openSync(path, 'a', 0o600));
  const db = new DatabaseSync(path);
  try {
    chmodSync(path, 0o600);
    db.exec(SCHEMA);

    const isGradedStmt = db.prepare('SELECT 1 FROM grade_outputs WHERE session_id = ?');
    const saveStmt = db.prepare(
      'INSERT INTO grade_outputs (session_id, output) VALUES (?, ?) ' +
        'ON CONFLICT(session_id) DO UPDATE SET output = excluded.output',
    );
    const listStmt = db.prepare('SELECT session_id, output FROM grade_outputs ORDER BY session_id');
    const lockStmt = db.prepare('SELECT pid FROM grading_lock WHERE id = 1');
    const takeLockStmt = db.prepare(
      'INSERT INTO grading_lock (id, pid) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET pid = excluded.pid',
    );
    const releaseLockStmt = db.prepare('DELETE FROM grading_lock WHERE id = 1 AND pid = ?');
    const listNotUploadedStmt = db.prepare(
      'SELECT session_id, output FROM grade_outputs g WHERE NOT EXISTS ' +
        '(SELECT 1 FROM uploaded_outputs u WHERE u.server = ? AND u.session_id = g.session_id) ' +
        'ORDER BY session_id',
    );
    const markUploadedStmt = db.prepare(
      'INSERT INTO uploaded_outputs (server, session_id) VALUES (?, ?) ON CONFLICT DO NOTHING',
    );

    return {
      isGraded: async (sessionId) => isGradedStmt.get(sessionId) !== undefined,
      save: async (output) => {
        saveStmt.run(output.sessionId, JSON.stringify(output));
      },
      list: async () => listStmt.all().map(parseRow),
      acquireGradingLock: () => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const row = lockStmt.get();
          // STRICT schema: pid is INTEGER NOT NULL.
          if (row !== undefined && isAlive(row.pid as number)) {
            db.exec('ROLLBACK');
            return false;
          }
          takeLockStmt.run(process.pid);
          db.exec('COMMIT');
          return true;
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK');
          throw error;
        }
      },
      releaseGradingLock: () => {
        releaseLockStmt.run(process.pid);
      },
      listNotUploaded: async (server) => listNotUploadedStmt.all(server).map(parseRow),
      markUploaded: async (server, sessionIds) => {
        db.exec('BEGIN');
        try {
          for (const sessionId of sessionIds) markUploadedStmt.run(server, sessionId);
          db.exec('COMMIT');
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK');
          throw error;
        }
      },
      close: () => {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

/** `join(os.homedir(), '.skill-scope', 'skill-scope.db')`. */
export function defaultStorePath(): string {
  return join(homedir(), '.skill-scope', 'skill-scope.db');
}

/** Parses a `grade_outputs` row; the error names only the Session id, never the row text. */
function parseRow(row: Record<string, unknown>): GradeOutput {
  // STRICT schema: both columns are TEXT NOT NULL.
  const sessionId = row.session_id as string;
  try {
    return JSON.parse(row.output as string) as GradeOutput;
  } catch {
    throw new Error(`stored output for Session ${sessionId} is not valid JSON`);
  }
}

/** Whether the process exists: `kill(pid, 0)` sends no signal; `EPERM` means it exists. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM') return true;
    if (code === 'ESRCH') return false;
    throw error;
  }
}
