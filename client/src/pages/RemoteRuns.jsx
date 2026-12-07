import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { getDevices, listRemoteCommands, submitRemoteCommand, cancelRemoteCommand, remoteArtifactUrl } from "../lib/api";
import "../Devices.css";

const PENDING_KEY = "dockvision-remote-pending";
const DRAFT_KEY = "dockvision-current-run";
function readDraft() {
  try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY)) || {}; } catch { return {}; }
}

const READINESS = {
  UNKNOWN: ["Unknown", "Unknown", "Waiting for a fresh diagnostic report from the PC."],
  DOCKER_UNAVAILABLE: ["Unavailable", "Unknown", "Start Docker Desktop on the selected PC and check its connector."],
  GUEST_NOT_READY: ["Ready", "Not running", "Start the Windows guest using the local launcher. Remote polling does not start it."],
  GUEST_PREPARING: ["Ready", "Preparing", "Windows guest setup is still in progress."],
  GUEST_PREPARATION_FAILED: ["Ready", "Preparation failed", "Review guest preparation diagnostics on the selected PC."],
  AGENT_NOT_READY: ["Ready", "Agent not ready", "The guest has not reported a fresh idle agent heartbeat. It may be busy or still starting."],
  GUEST_READY: ["Ready", "Ready", "The PC reports a fresh idle Windows guest. Admission will recheck readiness."],
};
function pendingIdentity() {
  try { return JSON.parse(sessionStorage.getItem(PENDING_KEY)) || null; } catch { return null; }
}

export default function RemoteRuns({ embedded = false }) {
  const [draft] = useState(readDraft);
  const [devices, setDevices] = useState([]);
  const [deviceId, setDeviceId] = useState(() => pendingIdentity()?.deviceId || draft.deviceId || "");
  const [commands, setCommands] = useState([]);
  const [mode, setMode] = useState(draft.executionMode || "builtin");
  const [name, setName] = useState(draft.testName || "");
  const [config, setConfig] = useState(draft.configContent ? { name: draft.configFileName, content: draft.configContent } : null);
  const [runner, setRunner] = useState(draft.runnerScriptContent ? { name: draft.runnerScriptName, content: draft.runnerScriptContent } : null);
  const [iterations, setIterations] = useState(draft.runOptions?.iterations ?? 1);
  const [captureInterval, setCaptureInterval] = useState(draft.runOptions?.captureIntervalSeconds ?? 5);
  const [timeout, setTimeoutSeconds] = useState(draft.runOptions?.iterationTimeoutSeconds ?? 300);
  const [transportEnabled, setTransportEnabled] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [lastChecked, setLastChecked] = useState(null);
  const [storageError, setStorageError] = useState("");
  const [consent, setConsent] = useState(false);
  const [pending, setPending] = useState(pendingIdentity);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const locked = useRef(false);
  const lifecycle = useRef(null);
  const uploadSequence = useRef(new Map());

  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...readDraft(), deviceId, executionMode: mode, testName: name,
        configFileName: config?.name || "", configContent: config?.content || "",
        runnerScriptName: runner?.name || "", runnerScriptContent: runner?.content || "",
        runnerScriptLanguage: runner?.name?.toLowerCase().endsWith(".py") ? "python" : "powershell",
        runOptions: { iterations, captureIntervalSeconds: captureInterval, iterationTimeoutSeconds: timeout } }));
      setStorageError("");
    } catch { setStorageError("Browser storage is unavailable or full. Preserve your inputs before leaving this page."); }
  }, [deviceId, mode, name, config, runner, iterations, captureInterval, timeout]);

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    let expiry;
    setFresh(false);
    setCommands([]);
    async function refresh() {
      expiry = window.setTimeout(() => { if (!controller.signal.aborted) setFresh(false); }, 15000);
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
        const data = await getDevices({ signal });
        if (controller.signal.aborted) return;
        if (!Array.isArray(data.devices)) throw new Error("Invalid PC readiness response.");
        setDevices(data.devices || []);
        setTransportEnabled(data.remoteCommandsEnabled === true);
        setFresh(true);
        setLastChecked(new Date().toLocaleTimeString());
        setError("");
        if (deviceId && data.remoteCommandsEnabled === true) {
          const history = await listRemoteCommands(deviceId, { signal });
          if (!controller.signal.aborted) { setCommands(history.commands || []); setError(""); }
        }
      } catch (failure) {
        if (!controller.signal.aborted) { setFresh(false); setError(failure.message); }
      } finally {
        window.clearTimeout(expiry);
        if (!controller.signal.aborted) { setLoading(false); timer = window.setTimeout(refresh, 5000); }
      }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); window.clearTimeout(expiry); };
  }, [deviceId]);

  async function readUpload(event, update, extensions, maxBytes) {
    const file = event.target.files?.[0];
    if (!file) return;
    const sequence = (uploadSequence.current.get(update) || 0) + 1;
    uploadSequence.current.set(update, sequence);
    update(null);
    try {
      if (!extensions.some((extension) => file.name.toLowerCase().endsWith(extension)) || file.size > maxBytes) {
        throw new Error(`Choose ${extensions.join(" or ")} within ${Math.floor(maxBytes / 1024)} KB.`);
      }
      const content = await file.text();
      if (!lifecycle.current?.signal.aborted && uploadSequence.current.get(update) === sequence) { update({ name: file.name, content }); setError(""); }
    } catch (failure) {
      if (!lifecycle.current?.signal.aborted && uploadSequence.current.get(update) === sequence) { update(null); setError(failure.message); }
    }
  }

  async function launch(event) {
    event.preventDefault();
    if (locked.current || pending || !ready || !consent || !config || (mode === "custom" && !runner)) return;
    locked.current = true;
    setBusy(true); setError(""); setMessage("");
    const identity = { deviceId, commandId: crypto.randomUUID() };
    // Persist identity before the first byte is sent. Never automatically create
    // another ID after a timeout or lost response; reconciliation is read-only.
    let identityPersisted = false;
    try {
      sessionStorage.setItem(PENDING_KEY, JSON.stringify(identity));
      identityPersisted = true;
      setPending(identity);
      const request = { executionMode: mode, testName: name, configFileName: config.name, configContent: config.content,
        runOptions: { iterations: Number(iterations), captureIntervalSeconds: Number(captureInterval), iterationTimeoutSeconds: Number(timeout) },
        ...(mode === "custom" ? { runnerScriptName: runner.name, runnerScriptContent: runner.content,
          runnerScriptLanguage: runner.name.toLowerCase().endsWith(".py") ? "python" : "powershell" } : {}) };
      await submitRemoteCommand(deviceId, identity.commandId, request, { signal: lifecycle.current.signal });
      sessionStorage.removeItem(PENDING_KEY);
      if (!lifecycle.current.signal.aborted) { setPending(null); setMessage("Queued in the cloud. Local admission is not confirmed yet."); }
    } catch (failure) {
      // Only explicit request rejection proves there was no admission. A 5xx or
      // network error is ambiguous and must retain the identity.
      if (!identityPersisted || (failure.status >= 400 && failure.status < 500)) {
        sessionStorage.removeItem(PENDING_KEY);
        if (!lifecycle.current.signal.aborted) setPending(null);
      }
      if (!lifecycle.current.signal.aborted) setError(`${failure.message} Check command history before another submission.`);
    } finally {
      locked.current = false;
      if (!lifecycle.current.signal.aborted) setBusy(false);
    }
  }

  async function reconcile() {
    if (locked.current || !pending) return;
    locked.current = true; setBusy(true);
    try {
      const history = await listRemoteCommands(pending.deviceId, { signal: lifecycle.current.signal });
      if (lifecycle.current.signal.aborted) return;
      if (!history.commands.some((command) => command.command_id === pending.commandId)) {
        setError("Command not found in recent history. Outcome is still uncertain; do not resubmit. Preserve this ID for review.");
        return;
      }
      sessionStorage.removeItem(PENDING_KEY); setPending(null); setError("");
      setDeviceId(pending.deviceId); setCommands(history.commands); setMessage("Existing command found. Nothing was resubmitted.");
    } catch (failure) { if (!lifecycle.current.signal.aborted) setError(failure.message); }
    finally { locked.current = false; if (!lifecycle.current.signal.aborted) setBusy(false); }
  }

  async function cancel(commandId) {
    if (locked.current) return;
    locked.current = true; setBusy(true);
    try {
      await cancelRemoteCommand(deviceId, commandId, { signal: lifecycle.current.signal });
      if (!lifecycle.current.signal.aborted) setMessage("Cancellation requested. The PC must reconnect and confirm the outcome; work may still be running.");
    } catch (failure) { if (!lifecycle.current.signal.aborted) setError(failure.message); }
    finally { locked.current = false; if (!lifecycle.current.signal.aborted) setBusy(false); }
  }

  const device = devices.find((item) => item.device_id === deviceId);
  const connected = fresh && device?.connected && !device.revoked_at;
  const diagnostic = connected ? READINESS[device.readiness_code] || READINESS.UNKNOWN
    : ["Unknown", "Unknown", deviceId ? "PC offline or readiness unavailable. Check the local connector, then wait for a fresh report." : "Choose a paired execution PC, or pair this PC first."];
  const ready = transportEnabled && connected && device.readiness_code === "GUEST_READY";
  return <main className="devices-page remote-runs">
    {!embedded && <><Link to="/dashboard">Dashboard</Link> · </>}<Link to="/devices">Pair or revoke a PC</Link>
    <h1>{embedded ? "Create New Test Run" : "Remote test runs"}</h1>
    <p>Restricted review preview. Your PC must run the explicitly consented execution service and an already-ready Windows guest.</p>
    <p>Outputs are relayed after completion: up to 32 files, 4 MB per file, 16 MB per run. Larger outputs remain on your PC.</p>
    {error && <p role="alert">{error}</p>}
    {storageError && <p role="alert">{storageError}</p>}
    {message && <p role="status">{message}</p>}
    {pending && <section aria-label="Uncertain submission"><strong>Unconfirmed command: {pending.commandId}</strong>
      <p>Do not submit a replacement. This identity survives refresh in this browser tab.</p>
      <button disabled={busy} onClick={() => void reconcile()}>Check existing command</button>
    </section>}
    <label htmlFor="remote-device">Execution PC</label>
    <select id="remote-device" value={deviceId} disabled={busy || !!pending} onChange={(event) => { setFresh(false); setConsent(false); setDeviceId(event.target.value); setCommands([]); }}>
      <option value="">Choose a paired PC</option>
      {devices.filter((item) => !item.revoked_at).map((item) => <option key={item.device_id} value={item.device_id}>
        {item.device_name} — {item.connected ? item.readiness_code || "UNKNOWN" : "Offline"}
      </option>)}
    </select>
    {loading ? <p>Loading PCs…</p> : !devices.length && <p>No paired PCs. Pair a PC first.</p>}
    <section aria-label="Launcher readiness">
      <h2>Launcher readiness</h2>
      <p>Diagnostics from the selected PC, not the Azure host. Last checked: {lastChecked || "Not checked"}.</p>
      <dl>
        <dt>PC connection</dt><dd>{connected ? "Online" : "Not connected"}</dd>
        <dt>Docker availability</dt><dd>{diagnostic[0]}</dd>
        <dt>Windows guest</dt><dd>{diagnostic[1]}</dd>
        <dt>Remote command transport</dt><dd>{fresh ? transportEnabled ? "Enabled" : "Disabled by administrator" : "Unknown"}</dd>
        <dt>Required launch readiness</dt><dd>{ready ? "Ready" : "Not ready"}</dd>
      </dl>
      <p>{diagnostic[2]}</p>
      {fresh && !transportEnabled && <p>Remote execution is disabled on the server. An administrator must review migrations 003–007 and explicitly enable the preview. No command will be queued.</p>}
    </section>
    <form onSubmit={(event) => void launch(event)}>
      <label htmlFor="remote-name">Test name</label><input id="remote-name" required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} disabled={busy || !!pending} />
      <label htmlFor="remote-mode">Execution mode</label><select id="remote-mode" value={mode} onChange={(event) => setMode(event.target.value)} disabled={busy || !!pending}>
        <option value="builtin">Built-in task plan</option><option value="custom">Custom runner</option>
      </select>
      <label htmlFor="remote-plan">Task plan / configuration JSON</label><input id="remote-plan" type="file" accept=".json" disabled={busy || !!pending} onChange={(event) => void readUpload(event, setConfig, [".json"], 1024 * 1024)} />
      {config && <p>Selected: {config.name}</p>}
      <button type="button" disabled={busy || !!pending} onClick={() => {
        try {
          const draft = JSON.parse(sessionStorage.getItem("dockvision-current-run") || "null");
          if (!draft?.configContent) throw new Error("Generate a plan and return here, or upload JSON.");
          setConfig({ name: draft.configFileName, content: draft.configContent });
          setName(draft.testName || name); setMode("builtin"); setError("");
        } catch (failure) { setError(failure.message); }
      }}>Use generated plan from this tab</button>
      <Link to="/create-a-task">Generate a task plan</Link>
      <button type="button" disabled={busy || !!pending} onClick={() => {
        uploadSequence.current.set(setConfig, (uploadSequence.current.get(setConfig) || 0) + 1);
        uploadSequence.current.set(setRunner, (uploadSequence.current.get(setRunner) || 0) + 1);
        setName(""); setConfig(null); setRunner(null); setConsent(false);
        setIterations(1); setCaptureInterval(5); setTimeoutSeconds(300); setMessage("");
      }}>Clear current inputs</button>
      {mode === "custom" && <><label htmlFor="remote-runner">Runner script (.py or .ps1)</label>
        <input id="remote-runner" type="file" accept=".py,.ps1" disabled={busy || !!pending} onChange={(event) => void readUpload(event, setRunner, [".py", ".ps1"], 256 * 1024)} />
        {runner && <p>Selected runner: {runner.name}</p>}</>}
      <label htmlFor="remote-iterations">Iterations</label><input id="remote-iterations" type="number" min="1" max="30" required value={iterations} disabled={busy || !!pending} onChange={(event) => setIterations(event.target.value)} />
      <label htmlFor="remote-capture">Capture interval (seconds)</label><select id="remote-capture" value={captureInterval} disabled={busy || !!pending} onChange={(event) => setCaptureInterval(event.target.value)}>{[5, 10, 30, 60].map((value) => <option key={value}>{value}</option>)}</select>
      <label htmlFor="remote-timeout">Iteration timeout (seconds)</label><input id="remote-timeout" type="number" min="1" required value={timeout} disabled={busy || !!pending} onChange={(event) => setTimeoutSeconds(event.target.value)} />
      <label><input type="checkbox" checked={consent} disabled={busy || !!pending} onChange={(event) => setConsent(event.target.checked)} /> I control this PC and authorize this plan or runner to execute in its Windows guest.</label>
      <button type="submit" disabled={busy || !!pending || !ready || !consent || !config || (mode === "custom" && !runner)}>Queue test on selected PC</button>
      {!ready && <p>Choose an online PC reporting GUEST_READY. Connectivity alone is insufficient.</p>}
    </form>
    <h2>Recent commands on selected PC</h2>
    {!commands.length && <p>No recent commands loaded.</p>}
    <ul>{commands.map((command) => {
      const snapshot = command.terminal_summary || command.observation;
      return <li key={command.command_id}>
        <strong>{command.test_name || command.command_id}</strong> — {command.state}{snapshot && ` / ${snapshot.status}`}
        <p>Command ID: {command.command_id}</p>
        {snapshot && <p>Completed iterations: {snapshot.completedIterations} / {snapshot.totalIterations}</p>}
        {command.observed_at && <p>Last PC observation: {new Date(command.observed_at).toLocaleString()} (may be stale while offline)</p>}
        {command.cancellation_requested_at && <p>Cancellation requested, not proof that guest work stopped.</p>}
        {command.state === "indeterminate" && <p>Admission uncertain. Operator review required; this slot remains blocked.</p>}
        {["queued", "delivered", "admitted", "indeterminate"].includes(command.state) && <button disabled={busy || !!command.cancellation_requested_at} onClick={() => void cancel(command.command_id)}>Request cancellation</button>}
        {command.observation?.logs && <pre>{command.observation.logs}</pre>}
        <ul>{command.observation?.artifacts?.map((file) => <li key={file.name}>
          <a href={remoteArtifactUrl(deviceId, command.command_id, file.name)}>{file.label} ({file.bytes} bytes)</a>
        </li>)}</ul>
      </li>;
    })}</ul>
  </main>;
}