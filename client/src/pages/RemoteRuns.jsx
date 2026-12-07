import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { getDevices, listRemoteCommands, submitRemoteCommand, cancelRemoteCommand, remoteArtifactUrl } from "../lib/api";
import "../Devices.css";

const PENDING_KEY = "dockvision-remote-pending";
function pendingIdentity() {
  try { return JSON.parse(sessionStorage.getItem(PENDING_KEY)) || null; } catch { return null; }
}

export default function RemoteRuns() {
  const [devices, setDevices] = useState([]);
  const [deviceId, setDeviceId] = useState("");
  const [commands, setCommands] = useState([]);
  const [mode, setMode] = useState("builtin");
  const [name, setName] = useState("");
  const [config, setConfig] = useState(null);
  const [runner, setRunner] = useState(null);
  const [iterations, setIterations] = useState(1);
  const [captureInterval, setCaptureInterval] = useState(5);
  const [timeout, setTimeoutSeconds] = useState(300);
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
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function refresh() {
      try {
        const data = await getDevices({ signal: controller.signal });
        if (controller.signal.aborted) return;
        setDevices(data.devices || []);
        if (deviceId) {
          const history = await listRemoteCommands(deviceId, { signal: controller.signal });
          if (!controller.signal.aborted) { setCommands(history.commands || []); setError(""); }
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.message);
      } finally {
        if (!controller.signal.aborted) { setLoading(false); timer = window.setTimeout(refresh, 5000); }
      }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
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
    if (locked.current || pending || !config || (mode === "custom" && !runner)) return;
    locked.current = true;
    setBusy(true); setError(""); setMessage("");
    const identity = { deviceId, commandId: crypto.randomUUID() };
    // Persist identity before the first byte is sent. Never automatically create
    // another ID after a timeout or lost response; reconciliation is read-only.
    try {
      sessionStorage.setItem(PENDING_KEY, JSON.stringify(identity));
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
      if (failure.status >= 400 && failure.status < 500) {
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
  const ready = device?.connected && !device.revoked_at && device.readiness_code === "GUEST_READY";
  return <main className="devices-page remote-runs">
    <Link to="/dashboard">Dashboard</Link> · <Link to="/devices">Pair or revoke a PC</Link>
    <h1>Remote test runs</h1>
    <p>Restricted review preview. Your PC must run the explicitly consented execution service and an already-ready Windows guest.</p>
    <p>Outputs are relayed after completion: up to 32 files, 4 MB per file, 16 MB per run. Larger outputs remain on your PC.</p>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {pending && <section aria-label="Uncertain submission"><strong>Unconfirmed command: {pending.commandId}</strong>
      <p>Do not submit a replacement. This identity survives refresh in this browser tab.</p>
      <button disabled={busy} onClick={() => void reconcile()}>Check existing command</button>
    </section>}
    <label htmlFor="remote-device">Execution PC</label>
    <select id="remote-device" value={deviceId} disabled={busy} onChange={(event) => { setDeviceId(event.target.value); setCommands([]); }}>
      <option value="">Choose a paired PC</option>
      {devices.filter((item) => !item.revoked_at).map((item) => <option key={item.device_id} value={item.device_id}>
        {item.device_name} — {item.connected ? item.readiness_code || "UNKNOWN" : "Offline"}
      </option>)}
    </select>
    {loading ? <p>Loading PCs…</p> : !devices.length && <p>No paired PCs. Pair a PC first.</p>}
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
      {mode === "custom" && <><label htmlFor="remote-runner">Runner script (.py or .ps1)</label>
        <input id="remote-runner" type="file" accept=".py,.ps1" disabled={busy || !!pending} onChange={(event) => void readUpload(event, setRunner, [".py", ".ps1"], 256 * 1024)} /></>}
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