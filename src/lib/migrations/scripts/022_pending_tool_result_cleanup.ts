import type { Migration } from '../types';

/**
 * Conversation erasure, database side.
 *
 * agent_runs has no foreign key to conversations (adding one would require a
 * table rebuild), so a conversation delete historically left its runs — and
 * every run-owned child — behind as orphans. These triggers make every delete
 * path own its runs, and the queue is the durable handoff the runtime drains
 * to remove app-generated tool result files.
 */
export const migration_022: Migration = {
  version: 22,
  name: 'pending_tool_result_cleanup',
  description:
    'Purge confirmed orphan agent runs and make conversation deletes remove owned runs, with a durable tool-result cleanup queue',
  up: [
    {
      type: 'rawSQL',
      // Shared exact schema: the runtime drain contract is one conversation
      // id per row and nothing else.
      sql: `CREATE TABLE IF NOT EXISTS pending_tool_result_cleanup (
  conversation_id TEXT PRIMARY KEY NOT NULL
)`,
    },
    {
      type: 'rawSQL',
      // Legacy sweep, enqueue before purge: the queue must outlive the runs so
      // the runtime can still clean their tool result files. NOT EXISTS keeps
      // every run whose conversation still exists untouched.
      sql: `INSERT OR IGNORE INTO pending_tool_result_cleanup (conversation_id)
            SELECT DISTINCT agent_runs.conversation_id
              FROM agent_runs
             WHERE NOT EXISTS (
               SELECT 1 FROM conversations
                WHERE conversations.id = agent_runs.conversation_id
             )`,
    },
    {
      type: 'rawSQL',
      // Run-owned children (events, checkpoints, approvals, delivered
      // evidence, tool result attachments) cascade from agent_runs through
      // their existing foreign keys, so only the runs need deleting here.
      sql: `DELETE FROM agent_runs
             WHERE NOT EXISTS (
               SELECT 1 FROM conversations
                WHERE conversations.id = agent_runs.conversation_id
             )`,
    },
    {
      type: 'rawSQL',
      sql: [
        // Fires for every conversation delete path — single, history clear,
        // bulk — because SQLite runs row triggers per deleted row.
        'DROP TRIGGER IF EXISTS pending_tool_result_cleanup_on_conversation_delete',
        `CREATE TRIGGER pending_tool_result_cleanup_on_conversation_delete
         AFTER DELETE ON conversations
         FOR EACH ROW
         BEGIN
           INSERT OR IGNORE INTO pending_tool_result_cleanup (conversation_id) VALUES (OLD.id);
           DELETE FROM agent_runs WHERE conversation_id = OLD.id;
         END`,
        // Closes the late-write window: a run may never be created for a
        // conversation that is gone. INSERT OR IGNORE does not suppress
        // RAISE(ABORT), so the runtime sees the rejection instead of silently
        // recreating an orphan run.
        'DROP TRIGGER IF EXISTS agent_runs_reject_missing_conversation',
        `CREATE TRIGGER agent_runs_reject_missing_conversation
         BEFORE INSERT ON agent_runs
         FOR EACH ROW
         WHEN NOT EXISTS (
           SELECT 1 FROM conversations
            WHERE conversations.id = NEW.conversation_id
         )
         BEGIN
           SELECT RAISE(ABORT, 'agent_runs.conversation_id references a missing conversation');
         END`,
      ],
    },
  ],
  down: [
    {
      type: 'rawSQL',
      // Structure only: runs purged by the legacy sweep are confirmed orphans
      // and are not restored.
      sql: [
        'DROP TRIGGER IF EXISTS pending_tool_result_cleanup_on_conversation_delete',
        'DROP TRIGGER IF EXISTS agent_runs_reject_missing_conversation',
        'DROP TABLE IF EXISTS pending_tool_result_cleanup',
      ],
    },
  ],
};
