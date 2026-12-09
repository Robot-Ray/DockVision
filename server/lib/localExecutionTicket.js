const { sign, verify, createHash } = require("node:crypto");

// Independent website/PC clocks can differ slightly. Do not extend expired
// tickets; only allow a bounded difference when checking future expiry.
const MAX_FUTURE_EXPIRY_MS = 65000;

function tokenDigest(token) {
  return createHash("sha256").update(token).digest("hex");
}

function issueTicket({ privateKey, userId, origin, tokenHash, now = Date.now() }) {
  if (!Number.isSafeInteger(userId) || userId < 1 || !/^[a-f0-9]{64}$/.test(tokenHash)) {
    throw new Error("Invalid local connection identity.");
  }
  const payload = Buffer.from(JSON.stringify({ userId, origin, tokenHash, expires: now + 60000 })).toString("base64url");
  return `${payload}.${sign(null, Buffer.from(payload), privateKey).toString("base64url")}`;
}

function verifyTicket(ticket, { publicKey, origin, token, now = Date.now() }) {
  try {
    if (typeof ticket !== "string" || ticket.length > 2048) return null;
    const [payload, signature, extra] = ticket.split(".");
    if (extra || !verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64url"))) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (data.origin !== origin || data.tokenHash !== tokenDigest(token) ||
        !Number.isSafeInteger(data.userId) || data.userId < 1 ||
        !Number.isSafeInteger(data.expires) || data.expires <= now || data.expires > now + MAX_FUTURE_EXPIRY_MS) return null;
    return data.userId;
  } catch {
    return null;
  }
}

module.exports = { issueTicket, verifyTicket, tokenDigest };