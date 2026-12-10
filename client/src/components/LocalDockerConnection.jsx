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
  const [showHelp, setShowHelp] = useState(false);
  const [showDownload, setShowDownload] = useState(false);
  const dialog = useRef(null);
  const trigger = useRef(null);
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
  useEffect(() => {
    if (!usesLocalDocker || !dialog.current) return;
    if (expanded && !dialog.current.open) dialog.current.showModal();
    if (!expanded && dialog.current.open) {
      dialog.current.close();
      trigger.current?.focus();
    }
  }, [expanded]);
  if (!usesLocalDocker) return null;

  function dismiss() {
    sessionStorage.setItem("dockvision-connection-dismissed", String(userId));
    setExpanded(false);
    setShowHelp(false);
    setShowDownload(false);
    if (requested) {
      const next = new URLSearchParams(searchParams);
      next.delete("connect");
      setSearchParams(next, { replace: true });
    }
  }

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
      {!expanded && <p role="status">{connectionState === "connected" ? message : connectionState === "checking" ? "Checking this PC..." : "This PC is not connected."}</p>}
      <button ref={trigger} className="btn" aria-haspopup="dialog" aria-expanded={expanded} aria-controls="pc-connection-details" onClick={() => setExpanded(true)}>Connect this PC</button>
      <dialog ref={dialog} id="pc-connection-details" className="pc-connection-dialog" aria-labelledby="pc-connection-title" onCancel={(event) => { event.preventDefault(); dismiss(); }}>
      {expanded && <>
      <h2 id="pc-connection-title">{connectionState === "approval" ? "Allow this account to use this PC" : connectionState === "connected" ? "This PC is connected" : "Is DockVision installed on this PC?"}</h2>
      <p role="status">{message}</p>
      {connectionState === "approval" && <p>Approval lets your account use this PC. It does not start a test.</p>}
      <button className="btn" disabled={busy} onClick={() => { setShowDownload(false); setCheckAttempt((value) => value + 1); }}>{connectionState === "unavailable" ? "Yes, connect" : "Check connection again"}</button>
      <button className="btn" aria-expanded={showDownload} onClick={() => setShowDownload(true)}>No, download</button>
      {connectionState === "approval" && <button className="btn" disabled={busy} onClick={() => updateApproval()}>Allow this PC</button>}
      {connectionState === "connected" && <button className="btn" disabled={busy} onClick={() => updateApproval(true)}>Revoke PC access</button>}
      <button className="btn" aria-expanded={showHelp} aria-controls="pc-install-help" onClick={() => setShowHelp((value) => !value)}>Help</button>
      <button className="btn" onClick={dismiss}>Not now</button>
      {showDownload && <DockerInstallHelp compact />}
      {showHelp && <div id="pc-install-help"><DockerInstallHelp /></div>}
      </>}
      </dialog>
    </div>
  </section>;
}