const { createHash } = require("node:crypto");
const { LaunchError } = require("../lib/launchRequest");
const { COMMAND_ID } = require("../lib/remoteCommand");
const { ARTIFACT_NAME, MAX_FILE_BYTES, validateObservation } = require("../lib/remoteObservation");
const digest = (credential) => createHash("sha256").update(credential).digest("hex");
const agentScope = `c.device_id = d.device_id AND c.owner_user_id = d.owner_user_id
  AND d.credential_hash = $1 AND d.revoked_at IS NULL
  AND u.user_id = d.owner_user_id AND u.deletion_status = 'active'`;

function createObservationStore(db) {
  return {
    async list(owner, deviceId) {
      if (!COMMAND_ID.test(deviceId)) return [];
      const result = await db.query(`SELECT command_id, device_id, state, receipt, terminal_summary,
        observation, observed_at, cancellation_requested_at, created_at,
        request->>'testName' AS test_name FROM execution_commands
        WHERE owner_user_id = $1 AND device_id = $2 ORDER BY created_at DESC, command_id DESC LIMIT 100`, [owner, deviceId]);
      return result.rows;
    },
    async requestCancel(owner, deviceId, commandId) {
      if (!COMMAND_ID.test(deviceId) || !COMMAND_ID.test(commandId)) return null;
      // No row is removed or expired to simulate cancellation. Undelivered work
      // is rejected by the PC; delivered work is reconciled before cancellation.
      const result = await db.query(`UPDATE execution_commands SET cancellation_requested_at =
        COALESCE(cancellation_requested_at, CURRENT_TIMESTAMP)
        WHERE owner_user_id = $1 AND device_id = $2 AND command_id = $3
        AND state IN ('queued', 'delivered', 'admitted', 'indeterminate')
        RETURNING command_id, state, cancellation_requested_at`, [owner, deviceId, commandId]);
      return result.rows[0] || null;
    },
    async pending(credential) {
      // Bounded repair window includes finished records, so a crash after terminal
      // acknowledgement cannot permanently lose a pending artifact upload.
      const result = await db.query(`SELECT c.command_id, c.device_id, c.owner_user_id, c.request_hash,
        c.state, c.cancellation_requested_at, c.observation,
        ARRAY(SELECT a.artifact_name FROM execution_command_artifacts a WHERE a.command_id = c.command_id) AS uploaded
        FROM execution_commands c, execution_devices d, users u WHERE ${agentScope}
        AND (c.state = 'admitted' OR (c.state = 'finished' AND c.observation IS NOT NULL
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(c.observation->'artifacts') f
            WHERE NOT EXISTS (SELECT 1 FROM execution_command_artifacts a
              WHERE a.command_id = c.command_id AND a.artifact_name = f->>'name'))))
        ORDER BY (c.state = 'admitted') DESC, c.created_at DESC LIMIT 20`, [digest(credential)]);
      return result.rows;
    },
    async observe(credential, commandId, observation) {
      if (!validateObservation(commandId, observation)) throw new LaunchError(400, "INVALID_OBSERVATION", "Invalid bounded run observation.");
      const result = await db.query(`UPDATE execution_commands c SET observation = $3::jsonb, observed_at = CURRENT_TIMESTAMP
        FROM execution_devices d, users u WHERE ${agentScope} AND c.command_id = $2 AND c.state = 'admitted'
        AND ($3::jsonb->>'totalIterations')::integer = COALESCE((c.request->'runOptions'->>'iterations')::integer, 1)
        AND (c.observation IS NULL OR (
          (c.observation->>'completedIterations')::integer <= ($3::jsonb->>'completedIterations')::integer
          AND (c.observation->>'currentIteration')::integer <= ($3::jsonb->>'currentIteration')::integer
          AND (jsonb_array_length(c.observation->'artifacts') = 0 OR c.observation->'artifacts' = $3::jsonb->'artifacts')))
        RETURNING c.command_id`, [digest(credential), commandId, JSON.stringify(observation)]);
      return result.rows[0] || null;
    },
    async upload(credential, commandId, name, content) {
      if (!COMMAND_ID.test(commandId) || !ARTIFACT_NAME.test(name) || !Buffer.isBuffer(content) || content.length > MAX_FILE_BYTES) {
        throw new LaunchError(400, "INVALID_ARTIFACT", "Invalid bounded artifact.");
      }
      // Manifest is validated as a whole (32 files/16 MB). Its byte declaration
      // must match the blob. Fixed keys and immutable inserts bound total storage.
      const result = await db.query(`INSERT INTO execution_command_artifacts (command_id, artifact_name, content)
        SELECT c.command_id, $3::varchar(100), $4::bytea FROM execution_commands c, execution_devices d, users u
        WHERE ${agentScope} AND c.command_id = $2 AND c.state IN ('admitted', 'finished')
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(c.observation->'artifacts') f
          WHERE f->>'name' = $3::varchar(100) AND (f->>'bytes')::integer = octet_length($4::bytea))
        ON CONFLICT (command_id, artifact_name) DO UPDATE SET content = execution_command_artifacts.content
          WHERE execution_command_artifacts.content = EXCLUDED.content
        RETURNING artifact_name`, [digest(credential), commandId, name, content]);
      return result.rows[0] || null;
    },
    async artifact(owner, deviceId, commandId, name) {
      if (!COMMAND_ID.test(deviceId) || !COMMAND_ID.test(commandId) || !ARTIFACT_NAME.test(name)) return null;
      const result = await db.query(`SELECT a.content FROM execution_command_artifacts a
        JOIN execution_commands c ON c.command_id = a.command_id
        WHERE c.owner_user_id = $1 AND c.device_id = $2 AND c.command_id = $3 AND a.artifact_name = $4`, [owner, deviceId, commandId, name]);
      return result.rows[0] || null;
    },
  };
}

module.exports = { createObservationStore };