const express = require("express");
const cookieParser = require("cookie-parser");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { createRequireAuthenticatedUser } = require("../middleware/requireAuthenticatedUser");
const { createCommandStore } = require("./commands");
const { COMMAND_ID } = require("../lib/remoteCommand");
const { createObservationStore } = require("./observations");
const { MAX_FILE_BYTES } = require("../lib/remoteObservation");

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hashToken = (token) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const READINESS_CODES = new Set(["UNKNOWN", "DOCKER_UNAVAILABLE", "GUEST_NOT_READY",
  "GUEST_PREPARING", "GUEST_PREPARATION_FAILED", "AGENT_NOT_READY", "GUEST_READY"]);

function failure(res, status, code, message) {
  return res.status(status).json({ success: false, code, message, fieldErrors: [] });
}

// All database mutations use database time. Redemption is one statement, so a
// concurrent attempt cannot consume the same pairing or insert a second device.
function createDeviceStore(db) {
  return {
    async authenticate(credential) {
      const result = await db.query(`SELECT d.device_id FROM execution_devices d
        JOIN users u ON u.user_id = d.owner_user_id
        WHERE d.credential_hash = $1 AND d.revoked_at IS NULL AND u.deletion_status = 'active'`, [hashToken(credential)]);
      return result.rows[0] || null;
    },
    async createPairing(ownerUserId, deviceName) {
      const token = newToken();
      const result = await db.query(`
        INSERT INTO execution_pairings (pairing_hash, owner_user_id, device_name, expires_at)
        SELECT $1, user_id, $3, CURRENT_TIMESTAMP + INTERVAL '10 minutes'
        FROM users WHERE user_id = $2 AND deletion_status = 'active'
        RETURNING expires_at`, [hashToken(token), ownerUserId, deviceName]);
      if (!result.rows[0]) return null;
      return { pairingToken: token, expiresAt: result.rows[0].expires_at };
    },
    async redeem(pairingToken, credential) {
      const deviceId = randomUUID();
      const result = await db.query(`
        WITH claimed AS (
          DELETE FROM execution_pairings p USING users u
          WHERE p.pairing_hash = $1 AND p.expires_at > CURRENT_TIMESTAMP
            AND u.user_id = p.owner_user_id AND u.deletion_status = 'active'
          RETURNING p.owner_user_id, p.device_name
        )
        INSERT INTO execution_devices (device_id, owner_user_id, device_name, credential_hash)
        SELECT $2, owner_user_id, device_name, $3 FROM claimed
        RETURNING device_id, device_name`, [hashToken(pairingToken), deviceId, hashToken(credential)]);
      return result.rows[0] || null;
    },
    async list(ownerUserId) {
      const result = await db.query(`
        SELECT device_id, device_name, created_at, last_seen_at, revoked_at,
          COALESCE(revoked_at IS NULL AND last_seen_at > CURRENT_TIMESTAMP - INTERVAL '60 seconds', false) AS connected,
          CASE WHEN revoked_at IS NULL AND last_seen_at > CURRENT_TIMESTAMP - INTERVAL '60 seconds'
            THEN readiness_code ELSE 'UNKNOWN' END AS readiness_code
        FROM execution_devices WHERE owner_user_id = $1
        ORDER BY created_at DESC, device_id`, [ownerUserId]);
      return result.rows;
    },
    async revoke(ownerUserId, deviceId) {
      const result = await db.query(`
        UPDATE execution_devices SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP)
        WHERE owner_user_id = $1 AND device_id = $2 RETURNING device_id`, [ownerUserId, deviceId]);
      return result.rows.length > 0;
    },
    async heartbeat(credential, readinessCode = "UNKNOWN") {
      if (!READINESS_CODES.has(readinessCode)) throw new Error("Invalid readiness code.");
      const result = await db.query(`
        UPDATE execution_devices d SET last_seen_at = CURRENT_TIMESTAMP, readiness_code = $2
        FROM users u WHERE d.credential_hash = $1 AND d.revoked_at IS NULL
          AND u.user_id = d.owner_user_id AND u.deletion_status = 'active'
        RETURNING d.device_id`, [hashToken(credential), readinessCode]);
      return result.rows[0] || null;
    },
  };
}

function createDeviceRouters({ db, store = createDeviceStore(db), commandsEnabled = false, commandStore = createCommandStore(db), observationStore = createObservationStore(db) }) {
  const browser = express.Router();
  const agent = express.Router();
  const json = express.json({ limit: "2kb", strict: true });
  const wrap = (handler) => async (req, res, next) => {
    try { await handler(req, res); } catch (error) { next(error); }
  };
  const transportEnabled = (req, res, next) => commandsEnabled ? next() :
    failure(res, 503, "EXECUTION_NOT_CONFIGURED", "Remote command transport is disabled. No command was queued.");

  browser.use(cookieParser(), createRequireAuthenticatedUser({ db }));
  browser.post("/pairings", json, wrap(async (req, res) => {
    const name = req.body?.deviceName;
    if (typeof name !== "string" || !name.trim() || name.trim().length > 80 || /[\x00-\x1f\x7f]/.test(name)) {
      return failure(res, 400, "INVALID_DEVICE_NAME", "Enter a PC name of 1–80 characters without control characters.");
    }
    const pairing = await store.createPairing(req.auth.userId, name.trim());
    if (!pairing) return failure(res, 423, "ACCOUNT_DELETION_PENDING", "This account cannot pair a PC.");
    return res.status(201).json({ success: true, ...pairing });
  }));
  browser.get("/", wrap(async (req, res) => {
    res.json({ success: true, remoteCommandsEnabled: commandsEnabled === true, devices: await store.list(req.auth.userId) });
  }));
  browser.delete("/:deviceId", wrap(async (req, res) => {
    if (!UUID_PATTERN.test(req.params.deviceId) || !(await store.revoke(req.auth.userId, req.params.deviceId))) {
      return failure(res, 404, "DEVICE_NOT_FOUND", "PC not found.");
    }
    return res.json({ success: true });
  }));

  // Separate development API: HTTP 202 means durable cloud queueing, not a run.
  // This never replaces the guarded /api/runs/start response contract.
  browser.post("/:deviceId/commands", transportEnabled, express.json({ limit: "10mb" }), wrap(async (req, res) => {
    const body = req.body || {};
    if (Object.keys(body).sort().join(",") !== "commandId,request") {
      return failure(res, 400, "INVALID_COMMAND_REQUEST", "Provide commandId and request only.");
    }
    const command = await commandStore.enqueue(req.auth.userId, req.params.deviceId, body.commandId, body.request);
    return res.status(202).json({ success: true, command, locallyAdmitted: ["admitted", "finished"].includes(command.state) });
  }));
  browser.get("/:deviceId/commands/:commandId", transportEnabled, wrap(async (req, res) => {
    if (!COMMAND_ID.test(req.params.commandId) || !COMMAND_ID.test(req.params.deviceId)) {
      return failure(res, 404, "COMMAND_NOT_FOUND", "Command not found.");
    }
    const command = await commandStore.get(req.auth.userId, req.params.commandId);
    if (!command || command.device_id !== req.params.deviceId) return failure(res, 404, "COMMAND_NOT_FOUND", "Command not found.");
    return res.json({ success: true, command, locallyAdmitted: ["admitted", "finished"].includes(command.state) });
  }));

  browser.get("/:deviceId/commands", transportEnabled, wrap(async (req, res) => {
    return res.json({ success: true, commands: await observationStore.list(req.auth.userId, req.params.deviceId) });
  }));
  browser.post("/:deviceId/commands/:commandId/cancel", transportEnabled, json, wrap(async (req, res) => {
    if (Object.keys(req.body || {}).length) return failure(res, 400, "INVALID_COMMAND_REQUEST", "Cancellation takes no fields.");
    const command = await observationStore.requestCancel(req.auth.userId, req.params.deviceId, req.params.commandId);
    if (!command) return failure(res, 409, "COMMAND_NOT_CANCELLABLE", "Command is unavailable or already terminal.");
    return res.status(202).json({ success: true, command, message: "Cancellation requested, not confirmed." });
  }));
  browser.get("/:deviceId/commands/:commandId/artifacts/:name", transportEnabled, wrap(async (req, res) => {
    const artifact = await observationStore.artifact(req.auth.userId, req.params.deviceId, req.params.commandId, req.params.name);
    if (!artifact) return failure(res, 404, "ARTIFACT_NOT_AVAILABLE", "Artifact is unavailable or has not been relayed.");
    // Bounded cached download, not a PC filesystem proxy. Express supplies HEAD
    // and content length; ranges are explicitly unsupported by this API.
    res.set("Accept-Ranges", "none");
    if (req.get("range")) return res.status(416).end();
    res.set("Content-Type", "application/octet-stream");
    res.set("Content-Disposition", `attachment; filename="${req.params.name}"`);
    return res.send(artifact.content);
  }));

  // Only these exact POST routes bypass the browser Basic gate. Bearer device
  // credentials never grant access to browser routes or accept browser cookies.
  agent.post("/pair", json, wrap(async (req, res) => {
    const { pairingToken, credential } = req.body || {};
    if (typeof pairingToken !== "string" || typeof credential !== "string" ||
        !TOKEN_PATTERN.test(pairingToken) || !TOKEN_PATTERN.test(credential) || pairingToken === credential) {
      return failure(res, 400, "INVALID_PAIRING_REQUEST", "Two distinct 256-bit tokens are required.");
    }
    const device = await store.redeem(pairingToken, credential);
    if (!device) return failure(res, 401, "PAIRING_REJECTED", "Pairing expired, was consumed, or is not available.");
    return res.status(201).json({ success: true, deviceId: device.device_id, deviceName: device.device_name });
  }));
  agent.post("/heartbeat", json, wrap(async (req, res) => {
    const body = req.body || {};
    if (Array.isArray(body) || Object.keys(body).some((key) => key !== "readinessCode") ||
        (body.readinessCode !== undefined && !READINESS_CODES.has(body.readinessCode))) {
      return failure(res, 400, "INVALID_READINESS_REPORT", "Provide only a supported readiness code.");
    }
    const credential = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get("authorization") || "")?.[1];
    const device = credential ? await store.heartbeat(credential, body.readinessCode || "UNKNOWN") : null;
    if (!device) return failure(res, 401, "DEVICE_UNAUTHORIZED", "PC credential is invalid or revoked.");
    return res.json({ success: true, deviceId: device.device_id, executionConfigured: false });
  }));
  const authenticateAgent = async (req, res, next) => {
    try {
      const credential = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get("authorization") || "")?.[1];
      if (!credential || !(await store.authenticate(credential))) return failure(res, 401, "DEVICE_UNAUTHORIZED", "PC credential is invalid or revoked.");
      req.deviceCredential = credential;
      return next();
    } catch (error) { return next(error); }
  };
  agent.post("/commands/sync", transportEnabled, authenticateAgent, express.json({ limit: "64kb" }), wrap(async (req, res) => {
    const body = req.body || {};
    if (Array.isArray(body)) return failure(res, 400, "INVALID_OBSERVATION", "Expected object.");
    if (!Object.keys(body).length) return res.json({ success: true, commands: await observationStore.pending(req.deviceCredential) });
    if (Object.keys(body).sort().join(",") !== "commandId,observation") return failure(res, 400, "INVALID_OBSERVATION", "Expected commandId and observation.");
    const command = await observationStore.observe(req.deviceCredential, body.commandId, body.observation);
    if (!command) return failure(res, 409, "OBSERVATION_CONFLICT", "Observation is stale, terminal, or unavailable.");
    return res.json({ success: true });
  }));
  agent.post("/commands/:commandId/artifacts/:name", transportEnabled, authenticateAgent,
    express.raw({ type: "application/octet-stream", limit: MAX_FILE_BYTES }), wrap(async (req, res) => {
      const stored = await observationStore.upload(req.deviceCredential, req.params.commandId, req.params.name, req.body);
      if (!stored) return failure(res, 409, "ARTIFACT_CONFLICT", "Artifact is unavailable, conflicts, or is absent from the manifest.");
      return res.json({ success: true });
    }));
  for (const route of ["poll", "acknowledge", "pending-completions", "complete"]) {
    agent.post(`/commands/${route}`, transportEnabled, json, wrap(async (req, res) => {
      const credential = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get("authorization") || "")?.[1];
      if (!credential || !(await store.authenticate(credential))) {
        return failure(res, 401, "DEVICE_UNAUTHORIZED", "PC credential is invalid or revoked.");
      }
      const body = req.body || {};
      if (Array.isArray(body)) return failure(res, 400, "INVALID_COMMAND_REQUEST", "Command body must be an object.");
      if (["poll", "pending-completions"].includes(route)) {
        if (Object.keys(body).length) return failure(res, 400, "INVALID_COMMAND_REQUEST", "Poll body must be empty.");
        if (route === "pending-completions") return res.json({ success: true, commands: await commandStore.pendingCompletions(credential) });
        return res.json({ success: true, command: await commandStore.poll(credential) });
      }
      if (route === "complete") {
        if (Object.keys(body).sort().join(",") !== "commandId,summary") {
          return failure(res, 400, "INVALID_COMMAND_REQUEST", "Provide commandId and summary only.");
        }
        const command = await commandStore.complete(credential, body.commandId, body.summary);
        if (!command) return failure(res, 409, "COMMAND_COMPLETION_CONFLICT", "Command is unavailable or terminal summary conflicts.");
        return res.json({ success: true, command });
      }
      if (Object.keys(body).sort().join(",") !== "commandId,receipt") {
        return failure(res, 400, "INVALID_COMMAND_REQUEST", "Provide commandId and receipt only.");
      }
      const command = await commandStore.acknowledge(credential, body.commandId, body.receipt);
      if (!command) return failure(res, 409, "COMMAND_RECEIPT_CONFLICT", "Command is unavailable or receipt conflicts.");
      return res.json({ success: true, command });
    }));
  }
  for (const router of [browser, agent]) {
    router.use((error, req, res, next) => {
      if (res.headersSent) return next(error);
      if (error.type === "entity.too.large" || error.type === "entity.parse.failed") {
        return failure(res, error.status, "INVALID_DEVICE_REQUEST", "Request must be valid JSON within the endpoint size limit.");
      }
      if (error.fieldErrors || (error.status && error.code)) {
        return res.status(error.status || 400).json({ success: false, code: error.code, message: error.message, fieldErrors: error.fieldErrors || [] });
      }
      // Never log SQL arguments, credentials, or parser error bodies.
      return failure(res, 503, "DEVICE_SERVICE_UNAVAILABLE", "PC connection service is unavailable.");
    });
  }
  return { browser, agent };
}

module.exports = { createDeviceStore, createDeviceRouters };