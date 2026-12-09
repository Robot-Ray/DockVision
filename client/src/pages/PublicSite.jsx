import logo from "../assets/logo2.png";
import "../About.css";
import "../NavBar.css";

export default function PublicSite() {
  return <>
    <nav className="nav-bar" aria-label="Public website">
      <a className="nav-logo" href="/"><img src={logo} alt="DockVision home" /></a>
      <ul className="nav-links">
        <li><a href="#about">About</a></li>
        <li><a href="#downloads">Downloads</a></li>
      </ul>
    </nav>
    <main className="about-page">
      <section id="about" className="about-hero">
        <h1 className="about-title">DockVision</h1>
        <p className="about-description">Prepare automated tests, monitor execution, and review results on your own PC.</p>
        <p>This website provides product information and downloads. It does not run tests, pair computers, or upload your test files.</p>
      </section>
      <section className="about-workflow" aria-labelledby="workflow-title">
        <h2 id="workflow-title">How you use DockVision</h2>
        <ol>
          <li>Install and launch DockVision on your Windows PC.</li>
          <li>Open its local browser interface and use the local account flow.</li>
          <li>Prepare a task plan and, for Custom Runner mode, a runner script.</li>
          <li>Run the test in the local Windows test environment.</li>
          <li>Monitor progress and review results in the local application.</li>
        </ol>
        <p>The local application, backend, and Windows test environment stay together. No hosted account or PC pairing is required by this deployment model.</p>
      </section>
      <section id="downloads" className="workflow-card" aria-labelledby="downloads-title">
        <div className="workflow-text">
          <h2 id="downloads-title">Download DockVision</h2>
          <p>A public Windows installer is not available yet. The existing developer setup is not a one-click installation.</p>
          <p>A download will be offered here after the package and installation instructions have been verified. Do not submit test files to this website.</p>
        </div>
      </section>
    </main>
  </>;
}