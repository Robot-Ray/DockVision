import { useEffect, useRef, useState } from "react";
import { START_COMMAND } from "../lib/dockerSetupCommand.mjs";

export default function DockerInstallHelp({ compact = false }) {
  const [availability, setAvailability] = useState("loading");
  const [attempt, setAttempt] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const downloadRequest = useRef(null);
  useEffect(() => () => {
    downloadRequest.current?.abort();
    downloadRequest.current = null;
  }, []);
  async function download() {
    if (downloadRequest.current) return;
    const controller = new AbortController();
    downloadRequest.current = controller;
    setDownloading(true);
    setDownloadError("");
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch("/api/local-execution/launcher", { signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw new Error("Download unavailable. Please try again.");
      const file = await response.blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = "dockvision-start.cmd";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (downloadRequest.current) setDownloadError("Could not download setup. Please try again.");
    } finally {
      clearTimeout(timer);
      if (downloadRequest.current) setDownloading(false);
      downloadRequest.current = null;
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(() => controller.abort(), 10000);
    setAvailability("loading");
    fetch("/api/local-execution/setup", { signal: controller.signal, cache: "no-store" })
      .then((response) => { if (!response.ok) throw new Error(); return response.json(); })
      .then((data) => { if (active) setAvailability(data.available === true ? "ready" : "unpublished"); })
      .catch(() => { if (active) setAvailability("error"); })
      .finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [attempt]);

  const downloadControls = <>
    {availability === "loading" && <p>Checking download availability...</p>}
    {availability === "ready" && <button className="btn" disabled={downloading} onClick={download}>{downloading ? "Downloading..." : "Download DockVision (.cmd)"}</button>}
    {availability === "unpublished" && <p>The Docker setup download is not published yet.</p>}
    {availability === "error" && <p>Could not check download availability.</p>}
    {(availability === "error" || availability === "unpublished") && <button className="btn" onClick={() => setAttempt((value) => value + 1)}>Check download again</button>}
    {downloadError && <p role="alert">{downloadError}</p>}
  </>;
  if (compact) return <section aria-label="Download DockVision">
    {downloadControls}
    <p>Requires Docker Desktop running Linux containers. Save the .cmd file in a permanent folder and open it yourself, then return here and connect. It starts the service, not a test. Allow browser local access and approve this PC when asked.</p>
    <p>Already installed? Start your existing service instead; this download will not overwrite it. Windows readiness is checked separately.</p>
  </section>;

  return <section aria-label="Install or start DockVision">
      <h3>Install or start DockVision</h3>
      <p>No Windows installer, Git, Node, source build, or connection keys. Docker downloads the local service; your test files and results stay on this PC.</p>
      <section aria-labelledby="existing-setup">
        <h2 id="existing-setup">Already using DockVision?</h2>
        <p>Start Docker Desktop and your existing DockVision service, then check the connection again. Do not run new setup over an existing installation or use it as an upgrade. Finish active tests before changing services. Keep your existing Compose file, disks and artifacts.</p>
      </section>
      <section aria-labelledby="requirements">
        <h2 id="requirements">1. Check requirements</h2>
        <p>This setup targets Windows 11 x64 with Docker Desktop running Linux containers. Windows tests require virtualization/KVM support, adequate disk space for a 64 GB guest disk, and memory for a 4 GB Windows VM plus Docker and your PC. Hardware compatibility and Windows licensing are your responsibility.</p>
        <p>Install Docker Desktop from its official provider if missing. No local PostgreSQL or local website is needed. Docker access is powerful: only use a DockVision download from the website you trust.</p>
      </section>
      <section aria-labelledby="download-setup">
        <h2 id="download-setup">2. Download the Docker configuration</h2>
        {downloadControls}
      </section>
      {availability === "ready" && <section aria-labelledby="start-setup">
        <h2 id="start-setup">3. Start DockVision once</h2>
        <p>Save <code>dockvision-start.cmd</code> in a permanent folder and open it yourself. It writes the pinned Compose file beside it and runs the guarded setup below. No pasted commands are needed. Windows or browser warnings must be reviewed, not bypassed.</p>
        <pre style={{ overflowX: "auto", whiteSpace: "pre-wrap" }}><code>{START_COMMAND}</code></pre>
        <p>This creates dedicated folders under <code>C:\DockVision\Desktop</code> and starts only the execution service on port 5001. If those folders already contain another installation, or another service uses port 5001, stop and check your existing setup instead. Do not delete disks or stop another service to force setup.</p>
        <p>Later, start Docker Desktop and run only <code>docker compose -f .\dockvision-compose.yaml up -d</code> from the same folder. Keep the downloaded file: it pins the execution release. Do not download a new file to upgrade during active work.</p>
      </section>}
      <section aria-labelledby="approve-setup">
        <h2 id="approve-setup">4. Sign in and approve this PC</h2>
        <p>Allow local-device access if your browser asks, then use Allow this PC in the connection panel. Checking or approving never launches a test.</p>
        <p>If the service cannot be reached, it may be missing, stopped, or blocked by browser permissions. A browser connection failure alone cannot tell us which. Check Docker Desktop and your site permissions; do not disable browser security.</p>
      </section>
      <section aria-labelledby="windows-setup">
        <h2 id="windows-setup">5. Return to your dashboard</h2>
        <p>Refresh dashboard readiness after connecting. Windows is prepared on demand through the existing run flow, not by approving the PC. First Windows installation can exceed the readiness wait. A running container alone does not mean Windows is ready. Never blindly retry an uncertain test launch.</p>
        <p>Disks and results persist locally. Revoking approval or closing the website does not cancel accepted tests. Never use volume deletion or Docker pruning as a setup fix.</p>
      </section>
    </section>;
}