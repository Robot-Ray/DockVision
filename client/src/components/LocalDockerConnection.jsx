import { useState } from "react";
import { executionFetch, localConnectionSecret, usesLocalDocker } from "../lib/executionTransport.mjs";

export default function LocalDockerConnection() {
  const [secret, setSecret] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  if (!usesLocalDocker) return null;
  async function connect(event) {
    event.preventDefault();
    setBusy(true);
    try {
      localConnectionSecret(secret.trim());
      const response = await executionFetch("/api/health", { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error("Connection rejected. Check the secret and website verification key.");
      setSecret("");
      setMessage("Connected. Tests and artifacts stay on this PC. Refresh recent runs to load local history.");
    } catch (error) {
      localConnectionSecret("");
      setMessage(`${error.message} Start Docker Desktop and the DockVision package; allow local-device access if the browser asks.`);
    } finally { setBusy(false); }
  }
  return <section className="card" aria-label="Local Docker connection">
    <div className="card-body">
      <h2>Connect this PC</h2>
      <p>Start Docker Desktop and the DockVision Docker package. Paste its connection secret here. It stays in this browser tab; do not share it.</p>
      <form onSubmit={connect}>
        <label htmlFor="local-docker-secret">Docker connection secret</label>
        <input id="local-docker-secret" className="form-input" type="password" autoComplete="off" value={secret} onChange={(event) => setSecret(event.target.value)} required />
        <button className="btn" disabled={busy}>{busy ? "Connecting..." : "Connect local Docker"}</button>
        <button className="btn" type="button" disabled={busy} onClick={() => { localConnectionSecret(""); setSecret(""); setMessage("Disconnected. Existing tests continue locally; no cancellation was sent."); }}>Disconnect</button>
      </form>
      <p role="status">{message}</p>
    </div>
  </section>;
}