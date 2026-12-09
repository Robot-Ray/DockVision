const fs = require("node:fs");
const path = require("node:path");

// Synchronous publication keeps concurrent first approvals from replacing an owner.
function createLocalApproval(file) {
  function read() {
    try {
      const value = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!Number.isSafeInteger(value.userId) || value.userId < 1 || typeof value.approved !== "boolean") throw new Error("Invalid PC approval.");
      return value;
    } catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }
  function write(value) {
    const temporary = `${file}.pending`;
    fs.writeFileSync(temporary, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    try { fs.renameSync(temporary, file); }
    finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return {
    isApproved(userId) { const value = read(); return value?.userId === userId && value.approved; },
    approve(userId) {
      if (!Number.isSafeInteger(userId) || userId < 1) throw new Error("Invalid approval account.");
      const value = read();
      if (value && value.userId !== userId) return false;
      write({ userId, approved: true });
      return true;
    },
    revoke(userId) {
      if (read()?.userId !== userId) return false;
      write({ userId, approved: false });
      return true;
    },
  };
}

function createWebsiteKeyResolver(origin, request = fetch) {
  if (new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin) throw new Error("HTTPS website origin required.");
  let cached;
  let expires = 0;
  let pending;
  return async () => {
    if (cached && Date.now() < expires) return cached;
    if (!pending) pending = (async () => {
      const response = await request(`${origin}/api/local-execution/public-key`, {
        redirect: "error", signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error("Website verification key unavailable.");
      const body = await response.text();
      if (body.length > 4096) throw new Error("Invalid website verification key.");
      const key = require("node:crypto").createPublicKey(JSON.parse(body).publicKey);
      if (key.asymmetricKeyType !== "ed25519") throw new Error("Invalid website verification key.");
      cached = key;
      expires = Date.now() + 60000;
      return key;
    })().finally(() => { pending = null; });
    return pending;
  };
}

module.exports = { createLocalApproval, createWebsiteKeyResolver };