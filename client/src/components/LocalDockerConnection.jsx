import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { executionFetch, localAuthorizedFetch, usesLocalDocker } from "../lib/executionTransport.mjs";

async function readResponse(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || `PC connection failed (HTTP ${response.status}).`);
  return data;
}

export default function LocalDockerConnection() {
  const [message, setMessage] = useState("Checking this PC...");
  const [busy, setBusy] = useState(true);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const pending = useRef(false);
  const activeRequest = useRef(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (!usesLocalDocker) return;
    mounted.current = true;
    sessionStorage.removeItem("dockvision-local-secret");
    const controller = new AbortController();
    activeRequest.current = controller;
    let active = true;
    setBusy(true);
    setMessage("Checking this PC...");
    const timer = setTimeout(() => controller.abort(), 15000);
    executionFetch("/api/health", { signal: controller.signal })
      .then(readResponse)
      .then(() => { if (active) setMessage("Connected. This PC is approved for your account."); })
      .catch((error) => { if (active) setMessage(`${error.message} If local access is blocked, allow it in your browser's site permissions.`); })
      .finally(() => { clearTimeout(timer); if (active) setBusy(false); });
    return () => { active = false; mounted.current = false; clearTimeout(timer); activeRequest.current?.abort(); };
  }, [checkAttempt]);
  if (!usesLocalDocker) return null;

  async function updateApproval(revoke = false) {
    if (pending.current) return;
    pending.current = true;
    const controller = new AbortController();
    activeRequest.current = controller;
    const timer = setTimeout(() => controller.abort(), 15000);
    setBusy(true);
    setMessage(revoke ? "Revoking this PC's approval..." : "Requesting account authorization and local-device permission...");
    try {
      await readResponse(await localAuthorizedFetch(revoke ? "/api/connection/approval" : "/api/connection/approve", {
        method: revoke ? "DELETE" : "POST", signal: controller.signal,
      }));
      if (mounted.current) setMessage(revoke
        ? "PC access revoked. Existing tests continue; no cancellation was sent."
        : "Connected. This PC is approved for your account. Future sign-ins reconnect automatically.");
    } catch (error) {
      if (mounted.current) setMessage(`${error.message} Check Docker is running and allow local access in your browser.`);
    } finally {
      clearTimeout(timer);
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <section className="card" aria-label="Local Docker connection">
    <div className="card-body">
      <h2>Use this PC</h2>
      <p>Allow your signed-in DockVision account to run tests on this PC. Approve browser local-device access if asked. No keys or connection secrets are needed. Docker and the DockVision service must be running.</p>
      <p>Approval is saved on this PC for your account. Signing in again reconnects automatically; approving does not start a test.</p>
      <p>New PC or service not running? <Link to="/setup">Set up DockVision with Docker</Link>. No Windows installer is required.</p>
      <button className="btn" disabled={busy} onClick={() => setCheckAttempt((value) => value + 1)}>Check connection again</button>
      <button className="btn" disabled={busy} onClick={() => updateApproval()}>{busy ? "Checking connection..." : "Allow this PC"}</button>
      <button className="btn" disabled={busy} onClick={() => updateApproval(true)}>Revoke PC access</button>
      <p role="status">{message}</p>
    </div>
  </section>;
}