import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { createPairing, getDevices, revokeDevice } from "../lib/api";
import "../Devices.css";

export default function Devices() {
  const [devices, setDevices] = useState([]);
  const [name, setName] = useState("");
  const [pairing, setPairing] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const locked = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    getDevices({ signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setDevices(data.devices);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure.status === 401 ? "Sign in before managing your PCs." : failure.message);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { mounted.current = false; controller.abort(); };
  }, []);

  async function perform(action) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      if (mounted.current) setError(failure.message || "Request failed. Check your connection.");
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <main className="devices-page">
      <Link to="/dashboard">Back to dashboard</Link>
      <h1>Your execution PCs</h1>
      <p>Pair only a Windows PC you control. Connectivity does not mean Docker or the guest is ready.</p>
      <p><strong>Preview:</strong> the hosted dashboard and <Link to="/remote-runs">remote run workspace</Link> require the opted-in execution service on your PC. Pairing alone does not start Docker or Windows.</p>
      {error && <p role="alert">{error} <Link to="/login">Sign in</Link></p>}
      <form onSubmit={(event) => {
        event.preventDefault();
        void perform(async () => {
          setPairing(null);
          const result = await createPairing(name);
          if (mounted.current) setPairing(result);
        });
      }}>
        <label htmlFor="device-name">PC name</label>
        <input id="device-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} disabled={busy} />
        <button type="submit" disabled={busy || !name.trim()}>Create one-time pairing token</button>
      </form>
      {pairing && <section aria-label="Pairing token">
        <p>Treat this token like a password. It is single-use and expires at {new Date(pairing.expiresAt).toLocaleString()}.</p>
        <label htmlFor="pairing-token">One-time token</label>
        <input id="pairing-token" readOnly value={pairing.pairingToken} />
        <button type="button" onClick={() => setPairing(null)}>Hide token</button>
      </section>}
      <h2>Paired PCs</h2>
      <button type="button" disabled={busy || loading} onClick={() => void perform(async () => {
        const data = await getDevices();
        if (mounted.current) setDevices(data.devices);
      })}>Refresh PCs</button>
      {loading ? <p role="status">Loading PCs…</p> : devices.length === 0 ? <p>No paired PCs.</p> : (
        <ul>{devices.map((device) => <li key={device.device_id}>
          <strong>{device.device_name}</strong> — {device.revoked_at ? "Revoked" : device.connected ? "Connector online" : "Offline"}
          {!device.revoked_at && <button type="button" disabled={busy} onClick={() => {
            if (!window.confirm(`Revoke ${device.device_name}? This disconnects future access; it does not stop already running guest work.`)) return;
            void perform(async () => {
              await revokeDevice(device.device_id);
              const data = await getDevices();
              if (mounted.current) setDevices(data.devices);
            });
          }}>Revoke {device.device_name}</button>}
        </li>)}</ul>
      )}
    </main>
  );
}