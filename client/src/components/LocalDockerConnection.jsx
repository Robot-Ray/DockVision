import { useEffect, useRef, useState } from "react";
import { executionFetch, localConnectionSecret, usesLocalDocker } from "../lib/executionTransport.mjs";

export default function LocalDockerConnection() {
  const [secret, setSecret] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    if (!usesLocalDocker || !localConnectionSecret()) return;
    const controller = new AbortController();
    let active = true;
    pending.current = true;
    setBusy(true);
    setMessage("Checking saved connection and requesting account authorization automatically...");
    const timer = setTimeout(() => controller.abort(), 15000);
    checkConnection(controller.signal)
      .then(() => { if (active) setMessage("Connected. Tests and artifacts stay on this PC."); })
      .catch((error) => { if (active) setMessage(error.message); })
      .finally(() => {
        clearTimeout(timer);
        pending.current = false;
        if (active) setBusy(false);
      });
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, []);
  if (!usesLocalDocker) return null;
  async function checkConnection(signal) {
    const response = await executionFetch("/api/health", { signal });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.message || `Local connection rejected (HTTP ${response.status}).`);
    }
  }
  async function connect(event) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("Requesting account authorization automatically and connecting to Docker...");
    try {
      if (secret.trim()) localConnectionSecret(secret.trim());
      await checkConnection(AbortSignal.timeout(15000));
      setSecret("");
      setMessage("Connected. Tests and artifacts stay on this PC. Refresh recent runs to load local history.");
    } catch (error) {
      setMessage(`${error.message} Start Docker Desktop and the DockVision package; allow local-device access if the browser asks.`);
    } finally { pending.current = false; setBusy(false); }
  }
  return <section className="card" aria-label="Local Docker connection">
    <div className="card-body">
      <h2>Connect this PC</h2>
      <p>Start Docker Desktop and the DockVision Docker package. Paste its connection secret once. This tab automatically requests fresh authorization from your signed-in account; browser local-device permission still requires your approval. Do not share the secret.</p>
      <form onSubmit={connect}>
        <label htmlFor="local-docker-secret">Docker connection secret</label>
        <input id="local-docker-secret" className="form-input" type="password" autoComplete="off" value={secret} onChange={(event) => setSecret(event.target.value)} />
        <button className="btn" disabled={busy}>{busy ? "Connecting..." : "Connect local Docker"}</button>
        <button className="btn" type="button" disabled={busy} onClick={() => { localConnectionSecret(""); setSecret(""); setMessage("Disconnected. Existing tests continue locally; no cancellation was sent."); }}>Disconnect</button>
      </form>
      <p role="status">{message}</p>
    </div>
  </section>;
}