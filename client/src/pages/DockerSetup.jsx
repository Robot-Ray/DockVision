import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Navigation from "../components/Navigation.jsx";
import LocalDockerConnection from "../components/LocalDockerConnection.jsx";
import { START_COMMAND } from "../lib/dockerSetupCommand.mjs";
import "../About.css";

export default function DockerSetup() {
  const [availability, setAvailability] = useState("loading");
  const [attempt, setAttempt] = useState(0);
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

  return <>
    <Navigation />
    <main className="about-page">
      <h1>Set up this PC with Docker</h1>
      <p>No Windows installer, Git, Node, source build, or connection keys. Docker downloads the local service; your test files and results stay on this PC.</p>
      <section aria-labelledby="existing-setup">
        <h2 id="existing-setup">Already using DockVision?</h2>
        <p>Start Docker Desktop and your existing DockVision service, then check the connection below. Do not run new setup over an existing installation or use it as an upgrade. Finish active tests before changing services. Keep your existing Compose file, disks and artifacts.</p>
      </section>
      <section aria-labelledby="requirements">
        <h2 id="requirements">1. Check requirements</h2>
        <p>This setup targets Windows 11 x64 with Docker Desktop running Linux containers. Windows tests require virtualization/KVM support, adequate disk space for a 64 GB guest disk, and memory for a 4 GB Windows VM plus Docker and your PC. Hardware compatibility and Windows licensing are your responsibility.</p>
        <p>Install Docker Desktop from its official provider if missing. No local PostgreSQL or local website is needed. Docker access is powerful: only use a DockVision download from the website you trust.</p>
      </section>
      <section aria-labelledby="download-setup">
        <h2 id="download-setup">2. Download the Docker configuration</h2>
        {availability === "loading" && <p>Checking download availability...</p>}
        {availability === "ready" && <a href="/api/local-execution/compose" download="dockvision-compose.yaml">Download Docker setup</a>}
        {availability === "unpublished" && <p>The Docker setup download is not published yet. No installation command is available until the release image is published.</p>}
        {availability === "error" && <p>Could not check download availability. Your existing installation has not been changed.</p>}
        {(availability === "error" || availability === "unpublished") && <button className="btn" onClick={() => setAttempt((value) => value + 1)}>Check download again</button>}
      </section>
      {availability === "ready" && <section aria-labelledby="start-setup">
        <h2 id="start-setup">3. Start DockVision once</h2>
        <p>Save the file as <code>dockvision-compose.yaml</code> in a folder you will keep. Open PowerShell in that folder. For a NEW installation, run:</p>
        <pre style={{ overflowX: "auto", whiteSpace: "pre-wrap" }}><code>{START_COMMAND}</code></pre>
        <p>This creates dedicated folders under <code>C:\DockVision\Desktop</code> and starts only the execution service on port 5001. If those folders already contain another installation, or another service uses port 5001, stop and check your existing setup instead. Do not delete disks or stop another service to force setup.</p>
        <p>Later, start Docker Desktop and run only <code>docker compose -f .\dockvision-compose.yaml up -d</code> from the same folder. Keep the downloaded file: it pins the execution release. Do not download a new file to upgrade during active work.</p>
      </section>}
      <section aria-labelledby="approve-setup">
        <h2 id="approve-setup">4. Sign in and approve this PC</h2>
        <p><Link to="/login">Sign in</Link>, allow local-device access if your browser asks, then use Allow this PC below. Checking or approving never launches a test.</p>
        <p>If the service cannot be reached, it may be missing, stopped, or blocked by browser permissions. A browser connection failure alone cannot tell us which. Check Docker Desktop and your site permissions; do not disable browser security.</p>
        <LocalDockerConnection />
      </section>
      <section aria-labelledby="windows-setup">
        <h2 id="windows-setup">5. Return to your dashboard</h2>
        <p><Link to="/dashboard">Open Dashboard</Link> and refresh readiness after connecting. Windows is prepared on demand through the existing run flow, not by approving the PC. First Windows installation can exceed the readiness wait. A running container alone does not mean Windows is ready. Never blindly retry an uncertain test launch.</p>
        <p>Disks and results persist locally. Revoking approval or closing the website does not cancel accepted tests. Never use volume deletion or Docker pruning as a setup fix.</p>
      </section>
    </main>
  </>;
}