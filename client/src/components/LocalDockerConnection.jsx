import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import DockerInstallHelp from "./DockerInstallHelp.jsx";
import { executionFetch, localAuthorizedFetch, usesLocalDocker } from "../lib/executionTransport.mjs";

async function readResponse(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || `PC connection failed (HTTP ${response.status}).`);
    error.code = data.code;
    throw error;
  }
  return data;
}

export default function LocalDockerConnection({ userId }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("connect") === "1";
  const [expanded, setExpanded] = useState(false);
  const [showHelp, setShowHelp] = useState(requested);
  const [connectionState, setConnectionState] = useState("checking");
  const [message, setMessage] = useState("Checking this PC...");
  const [busy, setBusy] = useState(true);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const pending = useRef(false);
  const activeRequest = useRef(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (requested) {
      setExpanded(true);
      setShowHelp(true);
    }
  }, [requested]);
  useEffect(() => {
    if (!usesLocalDocker) return;
    mounted.current = true;
    sessionStorage.removeItem("dockvision-local-secret");
    const controller = new AbortController();
    activeRequest.current = controller;
    let active = true;
    setBusy(true);
    setConnectionState("checking");
    setMessage("Checking this PC...");
    const timer = setTimeout(() => controller.abort(), 15000);
    executionFetch("/api/health", { signal: controller.signal })
      .then(readResponse)
      .then(() => { if (active) {
        setConnectionState("connected");
        setMessage("Connected. This PC is approved for your account.");
      } })
      .catch((error) => { if (active) {
        setConnectionState(error.code === "PC_APPROVAL_REQUIRED" ? "approval" : "unavailable");
        setMessage(`${error.message} If local access is blocked, allow it in your browser's site permissions.`);
        if (sessionStorage.getItem("dockvision-connection-dismissed") !== String(userId)) setExpanded(true);
      } })
      .finally(() => { clearTimeout(timer); if (active) setBusy(false); });
    return () => { active = false; mounted.current = false; clearTimeout(timer); activeRequest.current?.abort(); };
  }, [checkAttempt, userId]);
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
      if (mounted.current) {
        setConnectionState(revoke ? "approval" : "connected");
        if (!revoke) {
          setExpanded(false);
          setShowHelp(false);
          sessionStorage.removeItem("dockvision-connection-dismissed");
          if (requested) {
            const next = new URLSearchParams(searchParams);
            next.delete("connect");
            setSearchParams(next, { replace: true });
          }
        }
      }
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
      <p role="status">{expanded ? message : connectionState === "connected" ? "Connected. This PC is approved for your account." : connectionState === "checking" ? "Checking this PC..." : "This PC is not connected."}</p>
      <button className="btn" aria-expanded={expanded} aria-controls="pc-connection-details" onClick={() => setExpanded((value) => !value)}>This PC connection</button>
      {expanded && <div id="pc-connection-details">
      <h2>{connectionState === "approval" ? "Allow this account to use this PC" : connectionState === "connected" ? "This PC is connected" : "Connect this PC"}</h2>
      <p>Allow your signed-in DockVision account to run tests on this PC. Approve browser local-device access if asked. No keys or connection secrets are needed. Docker and the DockVision service must be running.</p>
      <p>Approval is saved on this PC for your account. Signing in again reconnects automatically; approving does not start a test.</p>
      {connectionState === "unavailable" && <p>Could not connect. The service may be missing, stopped, or blocked by browser permissions; a failed request cannot distinguish these causes.</p>}
      <button className="btn" disabled={busy} onClick={() => setCheckAttempt((value) => value + 1)}>Check connection again</button>
      {connectionState === "approval" && <button className="btn" disabled={busy} onClick={() => updateApproval()}>Allow this PC</button>}
      {connectionState === "connected" && <button className="btn" disabled={busy} onClick={() => updateApproval(true)}>Revoke PC access</button>}
      <button className="btn" aria-expanded={showHelp} aria-controls="pc-install-help" onClick={() => setShowHelp((value) => !value)}>Install/start instructions</button>
      <button className="btn" disabled={busy} onClick={() => {
        sessionStorage.setItem("dockvision-connection-dismissed", String(userId));
        setExpanded(false);
        if (requested) {
          const next = new URLSearchParams(searchParams);
          next.delete("connect");
          setSearchParams(next, { replace: true });
        }
      }}>Not now</button>
      {showHelp && <div id="pc-install-help"><DockerInstallHelp /></div>}
      </div>}
    </div>
  </section>;
}