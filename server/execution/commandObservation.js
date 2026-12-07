const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { COMMAND_ID } = require("../lib/remoteCommand");
const { MAX_FILES, MAX_FILE_BYTES, MAX_RUN_BYTES, validateObservation } = require("../lib/remoteObservation");

async function readJson(file) {
  try { return JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, "")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

function createCommandObserver({ sharedRoot, journalRoot, deviceId, execution, readCompletion }) {
  return async function observe(command) {
    if (!COMMAND_ID.test(command?.command_id) || command.device_id !== deviceId ||
        !Number.isSafeInteger(command.owner_user_id) || command.owner_user_id < 1 ||
        !/^[a-f0-9]{64}$/.test(command.request_hash || "")) throw new Error("Invalid observation identity.");
    const runId = `run-command-${command.command_id}`;
    const root = path.join(sharedRoot, "runs", runId);
    const [meta, intent] = await Promise.all([readJson(path.join(root, "meta.json")),
      readJson(path.join(journalRoot, command.command_id, "intent.json"))]);
    if (meta?.runId !== runId || meta.ownerUserId !== command.owner_user_id ||
        meta.remoteCommand?.commandId !== command.command_id || meta.remoteCommand.requestHash !== command.request_hash ||
        intent?.deviceId !== deviceId || intent.commandId !== command.command_id ||
        intent.ownerUserId !== command.owner_user_id || intent.requestHash !== command.request_hash) return null;
    const summary = await readCompletion(command);
    if (command.cancellation_requested_at && !summary && command.state === "admitted") {
      // Existing guest and supervisor consume different cancellation markers.
      // Deliver both through the owner-scoped adapter; repeated requests are safe.
      await execution.cancelOwned(runId, command.owner_user_id);
      await execution.cancelOwned2(runId, command.owner_user_id);
    }
    const state = meta.iterationState;
    const observation = { runId, status: command.cancellation_requested_at ? "cancelling" :
      ["queued", "running", "cancelling"].includes(meta.status) ? meta.status : "running",
      totalIterations: state?.total, completedIterations: state?.completed, currentIteration: state?.current,
      logs: "", artifacts: [] };
    // Read only a bounded tail; uploaded scripts/configuration are not logs.
    if (Number.isInteger(state?.current) && state.current > 0 && state.current <= 30) {
      let handle;
      try {
        const file = path.join(root, "iterations", String(state.current), "logs", "task.log");
        const realRoot = await fs.realpath(root);
        const real = await fs.realpath(file);
        if (!real.startsWith(`${realRoot}${path.sep}`)) throw new Error("Log outside run root.");
        handle = await fs.open(real, "r");
        const stat = await handle.stat();
        const tail = Buffer.alloc(Math.min(12000, stat.size));
        const read = await handle.read(tail, 0, tail.length, Math.max(0, stat.size - tail.length));
        observation.logs = tail.subarray(0, read.bytesRead).toString("utf8");
      } catch (error) { if (error.code !== "ENOENT") throw error; }
      finally { await handle?.close(); }
    }
    // Relay only after terminal evidence. Files are selected deterministically,
    // restricted to known output locations, realpath checked and bounded. No
    // uploaded runner/config, heartbeat or host paths are ever serialized.
    const files = [];
    let finalized = false;
    if (summary) finalized = (await execution.readOwned(runId, command.owner_user_id))?.artifactsFinalized === true;
    const manifestFile = path.join(journalRoot, command.command_id, "outputs.json");
    const saved = await readJson(manifestFile);
    if (saved) {
      if (!validateObservation(command.command_id, saved.observation) || !Array.isArray(saved.files) ||
          saved.files.length !== saved.observation.artifacts.length) throw new Error("Corrupt output journal.");
      const realRoot = await fs.realpath(root);
      for (let index = 0; index < saved.files.length; index++) {
        const file = saved.files[index];
        const descriptor = saved.observation.artifacts[index];
        if (typeof file.relative !== "string" || file.relative.includes("..") || path.isAbsolute(file.relative) ||
            file.name !== descriptor.name) throw new Error("Invalid output journal path.");
        const real = await fs.realpath(path.join(root, file.relative));
        if (!real.startsWith(`${realRoot}${path.sep}`)) throw new Error("Output outside run root.");
        const handle = await fs.open(real, "r");
        let content;
        try {
          const buffer = Buffer.alloc(descriptor.bytes + 1);
          const read = await handle.read(buffer, 0, buffer.length, 0);
          content = buffer.subarray(0, read.bytesRead);
        } finally { await handle.close(); }
        if (content.length !== descriptor.bytes || createHash("sha256").update(content).digest("hex") !== file.hash) {
          throw new Error("Finalized output changed; preserve journal for review.");
        }
        files.push({ name: file.name, content });
      }
      return { observation: saved.observation, files, summary };
    }
    const manifest = [];
    if (summary && finalized) {
      const realRoot = await fs.realpath(root);
      let bytes = 0;
      async function collect(directory, depth = 0) {
        if (depth > 5 || files.length >= MAX_FILES) return;
        let entries;
        try { entries = await fs.readdir(directory, { withFileTypes: true }); }
        catch (error) { if (error.code === "ENOENT") return; throw error; }
        entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        for (const entry of entries) {
          if (entry.isSymbolicLink() || files.length >= MAX_FILES) continue;
          const file = path.join(directory, entry.name);
          const real = await fs.realpath(file);
          if (!real.startsWith(`${realRoot}${path.sep}`)) continue;
          const relative = path.relative(root, file).split(path.sep).join("/");
          if (entry.isDirectory()) {
            if (/^(logs|iterations|iterations\/[1-9][0-9]*|iterations\/[1-9][0-9]*\/(logs|screenshots|artifacts)(\/.+)?)$/.test(relative)) await collect(file, depth + 1);
            continue;
          }
          if (!entry.isFile() || !/^(result\.json|logs\/[^/]+|iterations\/[1-9][0-9]*\/(result\.json|logs\/.+|screenshots\/.+|artifacts\/.+))$/.test(relative)) continue;
          const extension = path.extname(entry.name).toLowerCase();
          if (![".json", ".txt", ".log", ".png", ".jpg", ".jpeg", ".zip", ".csv"].includes(extension)) continue;
          const handle = await fs.open(real, "r");
          let content;
          try {
            const stat = await handle.stat();
            if (stat.size > MAX_FILE_BYTES || bytes + stat.size > MAX_RUN_BYTES) continue;
            // Fixed-sized read bounds memory even if a file grows after stat.
            const buffer = Buffer.alloc(stat.size + 1);
            const read = await handle.read(buffer, 0, buffer.length, 0);
            if (read.bytesRead !== stat.size) continue;
            content = buffer.subarray(0, stat.size);
          } finally { await handle.close(); }
          const name = `file-${files.length}${extension}`;
          bytes += content.length;
          files.push({ name, content });
          manifest.push({ name, relative, hash: createHash("sha256").update(content).digest("hex") });
          observation.artifacts.push({ name, label: relative.slice(0, 160).replace(/[\x00-\x1f\x7f]/g, "_"), bytes: content.length });
        }
      }
      await collect(root);
    }
    if (!validateObservation(command.command_id, observation)) return null;
    if (summary && finalized) {
      const handle = await fs.open(manifestFile, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify({ observation, files: manifest })); await handle.sync(); }
      finally { await handle.close(); }
    }
    return { observation, files, summary: finalized ? summary : null };
  };
}

module.exports = { createCommandObserver };