const { createHash } = require("node:crypto");
const { COMMAND_ID, validateRemoteRequest, validateReceipt, validateTerminalSummary } = require("../lib/remoteCommand");
const { LaunchError } = require("../lib/launchRequest");

const hash = (value) => createHash("sha256").update(value).digest("hex");
const columns = "command_id, device_id, state, request_hash, receipt, terminal_summary, observation, observed_at, cancellation_requested_at, created_at, expires_at";

function createCommandStore(db) {
  async function get(ownerUserId, commandId) {
    const result = await db.query(`SELECT ${columns} FROM execution_commands
      WHERE owner_user_id = $1 AND command_id = $2`, [ownerUserId, commandId]);
    return result.rows[0] || null;
  }
  return {
    get,
    async enqueue(ownerUserId, deviceId, commandId, request) {
      if (!COMMAND_ID.test(commandId) || !COMMAND_ID.test(deviceId)) {
        throw new LaunchError(400, "INVALID_COMMAND_ID", "Use UUID v4 command and device identifiers.");
      }
      const digest = validateRemoteRequest(request);
      const existing = await get(ownerUserId, commandId);
      if (existing) {
        if (existing.device_id !== deviceId || existing.request_hash !== digest) {
          throw new LaunchError(409, "COMMAND_ID_CONFLICT", "This command ID already identifies different input.");
        }
        return existing;
      }
      // Expire only commands never delivered. Delivered commands may already have
      // caused guest side effects; elapsed time must never release their slot.
      await db.query(`UPDATE execution_commands SET state = 'expired'
        WHERE owner_user_id = $1 AND device_id = $2 AND state = 'queued'
          AND expires_at <= CURRENT_TIMESTAMP`, [ownerUserId, deviceId]);
      try {
        const result = await db.query(`INSERT INTO execution_commands
          (command_id, device_id, owner_user_id, request_hash, request)
          SELECT $1, d.device_id, d.owner_user_id, $4, $5::jsonb
          FROM execution_devices d JOIN users u ON u.user_id = d.owner_user_id
          WHERE d.device_id = $2 AND d.owner_user_id = $3 AND d.revoked_at IS NULL
            AND u.deletion_status = 'active'
            AND d.last_seen_at > CURRENT_TIMESTAMP - INTERVAL '60 seconds'
            AND d.readiness_code = 'GUEST_READY'
          RETURNING ${columns}`, [commandId, deviceId, ownerUserId, digest, JSON.stringify(request)]);
        if (!result.rows[0]) throw new LaunchError(409, "DEVICE_NOT_READY", "PC is not available for a remote command.");
        return result.rows[0];
      } catch (error) {
        if (error.code !== "23505") throw error;
        const duplicate = await get(ownerUserId, commandId);
        if (duplicate?.device_id === deviceId && duplicate.request_hash === digest) return duplicate;
        throw new LaunchError(409, "COMMAND_CONFLICT", "An unresolved command or command ID conflict blocks submission.");
      }
    },
    async poll(credential) {
      // One UPDATE atomically authenticates and records delivery before response.
      // Redelivery is intentional: the PC must reconcile rather than re-execute.
      const result = await db.query(`UPDATE execution_commands c
        SET state = 'delivered', delivered_at = COALESCE(c.delivered_at, CURRENT_TIMESTAMP)
        FROM execution_devices d, users u
        WHERE d.credential_hash = $1 AND d.revoked_at IS NULL
          AND u.user_id = d.owner_user_id AND u.deletion_status = 'active'
          AND c.device_id = d.device_id AND c.owner_user_id = d.owner_user_id
          AND (c.state = 'delivered' OR (c.state = 'queued' AND c.expires_at > CURRENT_TIMESTAMP))
        RETURNING c.command_id, c.device_id, c.owner_user_id, c.request_hash, c.request, c.expires_at, c.cancellation_requested_at`, [hash(credential)]);
      return result.rows[0] || null;
    },
    async acknowledge(credential, commandId, receipt) {
      if (!COMMAND_ID.test(commandId) || !validateReceipt(receipt) ||
          (receipt.state === "admitted" && receipt.runId !== `run-command-${commandId}`)) {
        throw new LaunchError(400, "INVALID_COMMAND_RECEIPT", "Invalid admission receipt.");
      }
      const result = await db.query(`UPDATE execution_commands c
        SET state = CASE WHEN c.state = 'finished' THEN c.state ELSE $3 END,
          receipt = $4::jsonb, acknowledged_at = COALESCE(c.acknowledged_at, CURRENT_TIMESTAMP)
        FROM execution_devices d, users u
        WHERE d.credential_hash = $1 AND d.revoked_at IS NULL
          AND u.user_id = d.owner_user_id AND u.deletion_status = 'active'
          AND c.device_id = d.device_id AND c.owner_user_id = d.owner_user_id
          AND c.command_id = $2
          AND (c.state = 'delivered' OR c.receipt = $4::jsonb)
        RETURNING c.command_id, c.state`, [hash(credential), commandId, receipt.state, JSON.stringify(receipt)]);
      return result.rows[0] || null;
    },
    async pendingCompletions(credential) {
      const result = await db.query(`SELECT c.command_id, c.device_id, c.owner_user_id, c.request_hash
        FROM execution_commands c JOIN execution_devices d ON d.device_id = c.device_id
        JOIN users u ON u.user_id = d.owner_user_id
        WHERE d.credential_hash = $1 AND d.revoked_at IS NULL AND u.deletion_status = 'active'
          AND c.owner_user_id = d.owner_user_id AND c.state = 'admitted'
        ORDER BY c.created_at, c.command_id LIMIT 1`, [hash(credential)]);
      return result.rows;
    },
    async complete(credential, commandId, summary) {
      if (!validateTerminalSummary(commandId, summary)) {
        throw new LaunchError(400, "INVALID_TERMINAL_SUMMARY", "Provide a bounded, valid terminal run summary.");
      }
      const result = await db.query(`UPDATE execution_commands c
        SET state = 'finished', terminal_summary = $3::jsonb,
          completed_at = COALESCE(c.completed_at, CURRENT_TIMESTAMP)
        FROM execution_devices d, users u
        WHERE d.credential_hash = $1 AND d.revoked_at IS NULL
          AND u.user_id = d.owner_user_id AND u.deletion_status = 'active'
          AND c.device_id = d.device_id AND c.owner_user_id = d.owner_user_id
          AND c.command_id = $2 AND c.receipt->>'state' = 'admitted'
          AND c.receipt->>'runId' = $3::jsonb->>'runId'
          AND ($3::jsonb->>'totalIterations')::integer = COALESCE((c.request->'runOptions'->>'iterations')::integer, 1)
          AND (c.state = 'admitted' OR (c.state = 'finished' AND c.terminal_summary = $3::jsonb))
        RETURNING c.command_id, c.state, c.terminal_summary`, [hash(credential), commandId, JSON.stringify(summary)]);
      return result.rows[0] || null;
    },
  };
}

module.exports = { createCommandStore };