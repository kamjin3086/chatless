// Real-SQLite coverage for migration 022: the production MigrationEngine and
// the registered chain run against a real SQLite file through the acceptance
// SqliteBridge, with the production FK enforcement setting.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from '@tauri-apps/plugin-sql';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SqliteBridge } from '../../../../docs/acceptance/sqliteBridge';
import { DatabaseMigrator } from '../index';
import { MigrationEngine } from '../engine';
import { migrationRegistry } from '../registry';
import { migration_022 } from '../scripts/022_pending_tool_result_cleanup';

vi.mock('@tauri-apps/plugin-sql', () => ({ default: {} }));

// The QA orphan signature this migration must erase: a completed run and its
// events survive the conversation delete; one event payload carries PDF text.
const PDF_TEXT = 'extracted pdf text block from the deleted chat';

let dir: string;
let bridge: SqliteBridge;
let engine: MigrationEngine;
let migrator: DatabaseMigrator;

function pluginSqlAdapter(): Database {
  return {
    select: async <T>(sql: string, params?: unknown[]) =>
      bridge.select<T>(sql, params ?? []),
    execute: async (sql: string, params?: unknown[]) => {
      await bridge.query(sql, params ?? []);
      const rows = await bridge.select<{ n: number }>('SELECT changes() AS n');
      return { rowsAffected: rows[0]?.n ?? 0 };
    },
  } as unknown as Database;
}

// The bridge server (Python sqlite3) leaves an implicit transaction open
// after DML until it is committed. An uncommitted fixture write would make
// the migration engine's explicit BEGIN fail, and the engine's ROLLBACK
// would then wipe the fixture. Every fixture write therefore runs inside an
// explicit transaction, and statements expected to fail are followed by a
// ROLLBACK so the connection returns to a clean state.
async function write(sql: string, params: unknown[] = []): Promise<void> {
  await bridge.query('BEGIN');
  try {
    await bridge.query(sql, params);
    await bridge.query('COMMIT');
  } catch (error) {
    await bridge.query('ROLLBACK');
    throw error;
  }
}

// Runs a statement that must fail and returns the surfaced error instead of
// throwing; an unexpected success is rolled back and reported.
async function writeExpectingFailure(
  sql: string,
  params: unknown[] = [],
): Promise<string> {
  await bridge.query('BEGIN');
  try {
    await bridge.query(sql, params);
  } catch (error) {
    await bridge.query('ROLLBACK');
    return error instanceof Error ? error.message : String(error);
  }
  await bridge.query('ROLLBACK');
  throw new Error('statement unexpectedly succeeded');
}

async function count(table: string, where?: string): Promise<number> {
  const rows = await bridge.select<{ n: number }>(
    `SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ''}`,
  );
  return rows[0].n;
}

async function queueIds(): Promise<string[]> {
  const rows = await bridge.select<{ conversation_id: string }>(
    'SELECT conversation_id FROM pending_tool_result_cleanup ORDER BY conversation_id',
  );
  return rows.map((row) => row.conversation_id);
}

// One conversation with the full run family production writes: run, eight
// events, checkpoint, approval, delivered evidence, tool result attachment.
async function seedConversationWithRunFamily(
  conversationId: string,
  runId: string,
): Promise<void> {
  await write(
    'INSERT INTO conversations (id, title, created_at, updated_at, model_id) VALUES (?, ?, 1, 1, ?)',
    [conversationId, `chat ${conversationId}`, 'model-x'],
  );
  await write(
    "INSERT INTO messages (id, conversation_id, role, content, created_at, updated_at, status) VALUES (?, ?, 'assistant', 'answer', 1, 1, 'done')",
    [`msg-${conversationId}`, conversationId],
  );
  await write(
    "INSERT INTO agent_runs (id, conversation_id, assistant_message_id, status, started_at, ended_at) VALUES (?, ?, ?, 'completed', 1, 2)",
    [runId, conversationId, `msg-${conversationId}`],
  );
  for (let seq = 1; seq <= 8; seq += 1) {
    const payload =
      seq === 4 ? JSON.stringify({ text: PDF_TEXT }) : JSON.stringify({ seq });
    await write(
      'INSERT INTO agent_run_events (id, run_id, conversation_id, seq, event_type, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, 1)',
      [
        `ev-${runId}-${seq}`,
        runId,
        conversationId,
        seq,
        seq === 4 ? 'tool_call_output' : 'assistant_message',
        payload,
      ],
    );
  }
  await write(
    "INSERT INTO agent_run_checkpoints (id, run_id, seq, kind, payload, created_at) VALUES (?, ?, 1, 'context', '{}', 1)",
    [`cp-${runId}`, runId],
  );
  await write(
    "INSERT INTO agent_approvals (id, run_id, conversation_id, server, tool, normalized_args, scope, status, created_at) VALUES (?, ?, ?, 'fs', 'write', '{}', 'call', 'approved', 1)",
    [`ap-${runId}`, runId, conversationId],
  );
  await write(
    'INSERT INTO agent_delivered_evidence (run_id, evidence_id, payload, created_at) VALUES (?, ?, ?, 1)',
    [runId, `evd-${runId}`, '{}'],
  );
  await write(
    'INSERT INTO tool_result_attachments (id, conversation_id, run_id, call_id, file_path, byte_size, content_hash, created_at) VALUES (?, ?, ?, ?, ?, 10, ?, 1)',
    [
      `att-${runId}`,
      conversationId,
      runId,
      `call-${runId}`,
      `/app-generated/tool-results/${runId}.txt`,
      `hash-${runId}`,
    ],
  );
  await write(
    "INSERT INTO android_document_attachments (conversation_id, handle, name, format, sections) VALUES (?, ?, ?, 'pdf', '[]')",
    [conversationId, `handle-${conversationId}`, 'doc.pdf'],
  );
}

async function triggerNames(): Promise<string[]> {
  const rows = await bridge.select<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
  );
  return rows.map((row) => row.name);
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatless-m022-'));
  bridge = new SqliteBridge(path.join(dir, 'test.sqlite'));
  // Production connections enable FK enforcement (DatabaseManager default).
  await bridge.query('PRAGMA foreign_keys = ON');
  engine = new MigrationEngine(pluginSqlAdapter());
  migrator = new DatabaseMigrator(pluginSqlAdapter());
  await engine.initialize();
});

afterEach(async () => {
  await bridge.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('registers migration 022 as the latest of a valid chain', () => {
  const validation = migrationRegistry.validate();
  expect(validation.errors).toEqual([]);
  expect(migrationRegistry.getLatestVersion()).toBe(22);
  expect(migrationRegistry.getMigration(22)).toBe(migration_022);
  expect(migration_022.version).toBe(22);
  expect(migration_022.name).toBe('pending_tool_result_cleanup');
  expect(migration_022.down?.length).toBeGreaterThan(0);
});

it('gives the queue the exact shared schema', async () => {
  await migrator.migrate();
  const columns = await bridge.select<{
    name: string;
    type: string;
    notnull: number;
    pk: number;
  }>('PRAGMA table_info(pending_tool_result_cleanup)');
  expect(columns).toHaveLength(1);
  expect(columns[0]).toMatchObject({
    name: 'conversation_id',
    type: 'TEXT',
    notnull: 1,
    pk: 1,
  });
}, 30_000);

it('purges confirmed orphan runs on upgrade, enqueued first, and keeps live runs', async () => {
  await migrator.migrateTo(21);
  await seedConversationWithRunFamily('conv-qa', 'run-qa');
  await seedConversationWithRunFamily('conv-live', 'run-live');

  // Pre-022 delete reproduces the QA orphan: conversation gone, the run and
  // its events (including the PDF text) survive because runs have no FK.
  await write("DELETE FROM conversations WHERE id = 'conv-qa'");
  expect(await count('agent_runs', "id = 'run-qa'")).toBe(1);
  expect(await count('agent_run_events', "run_id = 'run-qa'")).toBe(8);
  const pdfPayload = await bridge.select<{ payload: string }>(
    "SELECT payload FROM agent_run_events WHERE run_id = 'run-qa' AND seq = 4",
  );
  expect(pdfPayload[0].payload).toContain(PDF_TEXT);

  await migrator.migrate();

  // The orphan family is gone, children cascading from the purged run.
  expect(await count('agent_runs')).toBe(1);
  expect(await count('agent_run_events')).toBe(8);
  for (const table of [
    'agent_run_checkpoints',
    'agent_approvals',
    'agent_delivered_evidence',
    'tool_result_attachments',
  ]) {
    expect(await count(table, "run_id = 'run-qa'")).toBe(0);
  }
  // Enqueued before the purge, so the runtime can still clean the files.
  expect(await queueIds()).toEqual(['conv-qa']);
  // Retained control: the live conversation and its whole family untouched.
  expect(await count('conversations', "id = 'conv-live'")).toBe(1);
  expect(await count('agent_runs', "id = 'run-live'")).toBe(1);
  expect(await count('agent_run_events', "run_id = 'run-live'")).toBe(8);
  expect(await count('agent_run_checkpoints', "run_id = 'run-live'")).toBe(1);
  expect(await count('agent_approvals', "run_id = 'run-live'")).toBe(1);
  expect(await count('agent_delivered_evidence', "run_id = 'run-live'")).toBe(
    1,
  );
  expect(await count('tool_result_attachments', "run_id = 'run-live'")).toBe(1);
  expect(await count('android_document_attachments')).toBe(1);
}, 30_000);

it('enqueues and purges owned runs on every conversation delete path', async () => {
  await migrator.migrate();
  await seedConversationWithRunFamily('conv-a', 'run-a');
  await seedConversationWithRunFamily('conv-b', 'run-b');

  await write("DELETE FROM conversations WHERE id = 'conv-a'");
  expect(await count('agent_runs', "id = 'run-a'")).toBe(0);
  expect(await count('agent_run_events', "run_id = 'run-a'")).toBe(0);
  expect(await count('tool_result_attachments', "run_id = 'run-a'")).toBe(0);
  expect(await count('agent_runs', "id = 'run-b'")).toBe(1);
  expect(await queueIds()).toEqual(['conv-a']);

  // Bulk delete fires the same per-row triggers.
  await write('DELETE FROM conversations');
  expect(await count('agent_runs')).toBe(0);
  expect(await count('agent_run_events')).toBe(0);
  expect(await queueIds()).toEqual(['conv-a', 'conv-b']);
}, 30_000);

it('rejects late run creation for a missing conversation and keeps upserts safe', async () => {
  await migrator.migrate();
  await seedConversationWithRunFamily('conv-x', 'run-x');
  await write("DELETE FROM conversations WHERE id = 'conv-x'");

  const lateRun =
    "INSERT INTO agent_runs (id, conversation_id, assistant_message_id, status, started_at) VALUES ('run-late', 'conv-x', 'msg', 'running', 1)";
  expect(await writeExpectingFailure(lateRun)).toContain(
    'references a missing conversation',
  );
  // The production upsert shape does not swallow the trigger abort, so the
  // runtime sees the rejection instead of silently recreating an orphan.
  expect(
    await writeExpectingFailure(
      lateRun.replace('INSERT INTO', 'INSERT OR IGNORE INTO'),
    ),
  ).toContain('references a missing conversation');
  expect(await count('agent_runs', "id = 'run-late'")).toBe(0);

  // Upsert against an existing conversation neither duplicates nor deletes.
  await seedConversationWithRunFamily('conv-y', 'run-y');
  await write(
    "INSERT OR IGNORE INTO agent_runs (id, conversation_id, assistant_message_id, status, started_at) VALUES ('run-y', 'conv-y', 'msg', 'running', 1)",
  );
  expect(await count('agent_runs', "id = 'run-y'")).toBe(1);
  expect(await count('agent_runs')).toBe(1);
}, 30_000);

it('cascades run-owned children and rejects events for purged runs under FK enforcement', async () => {
  await migrator.migrate();
  const enforcement = await bridge.select<{ foreign_keys: number }>(
    'PRAGMA foreign_keys',
  );
  expect(enforcement[0].foreign_keys).toBe(1);

  await seedConversationWithRunFamily('conv-fk', 'run-fk');
  await write("DELETE FROM agent_runs WHERE id = 'run-fk'");
  for (const table of [
    'agent_run_events',
    'agent_run_checkpoints',
    'agent_approvals',
    'agent_delivered_evidence',
    'tool_result_attachments',
  ]) {
    expect(await count(table, "run_id = 'run-fk'")).toBe(0);
  }
  expect(await count('conversations', "id = 'conv-fk'")).toBe(1);

  // A late event for a purged run cannot be inserted while FKs are enforced.
  expect(
    await writeExpectingFailure(
      "INSERT INTO agent_run_events (id, run_id, conversation_id, seq, event_type, payload, created_at) VALUES ('ev-late', 'run-fk', 'conv-fk', 99, 'assistant_message', '{}', 1)",
    ),
  ).toMatch(/FOREIGN KEY/);
}, 30_000);

it('conversation updates never touch runs or the queue', async () => {
  await migrator.migrate();
  await seedConversationWithRunFamily('conv-u', 'run-u');

  await write("UPDATE conversations SET title = 'renamed' WHERE id = 'conv-u'");
  expect(await count('agent_runs', "id = 'run-u'")).toBe(1);
  expect(await count('agent_run_events', "run_id = 'run-u'")).toBe(8);
  expect(await queueIds()).toEqual([]);
}, 30_000);

it('rolls back to v21 by removing triggers and the queue table, then re-applies', async () => {
  await migrator.migrate();
  expect(await count('pending_tool_result_cleanup')).toBe(0);

  await migrator.rollbackTo(21);
  expect(await engine.getCurrentVersion()).toBe(21);
  expect(await triggerNames()).toEqual([]);
  const table = await bridge.select<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pending_tool_result_cleanup'",
  );
  expect(table).toEqual([]);

  await migrator.migrate();
  expect(await engine.getCurrentVersion()).toBe(22);
  expect(await triggerNames()).toEqual([
    'agent_runs_reject_missing_conversation',
    'pending_tool_result_cleanup_on_conversation_delete',
  ]);
}, 30_000);

it('rolls back a failing migration through the engine without partial writes', async () => {
  const failing = {
    version: 99,
    name: 'failing_probe',
    description: 'synthetic failure for the rollback path',
    up: [
      {
        type: 'rawSQL' as const,
        sql: 'CREATE TABLE synthetic_rollback_probe (a TEXT)',
      },
      {
        type: 'rawSQL' as const,
        sql: 'SELECT * FROM definitely_missing_table',
      },
    ],
  };
  const results = await engine.migrateUp([failing]);
  expect(results[0].success).toBe(false);
  const table = await bridge.select<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'synthetic_rollback_probe'",
  );
  expect(table).toEqual([]);
  const recorded = await bridge.select<{ version: number }>(
    'SELECT version FROM schema_migrations WHERE version = 99',
  );
  expect(recorded).toEqual([]);
}, 30_000);
