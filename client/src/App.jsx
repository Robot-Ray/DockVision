import { BrowserRouter as Router, Routes, Route } from "react-router-dom";
import TitlePage from "./pages/TitlePage.jsx";
import About from "./pages/About.jsx";
import Contact from "./pages/Contact.jsx";
import TestPage from "./pages/running-test/TestPage.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import Confirmation from "./pages/Confirmation.jsx";
import ConfigurationSettings from "./pages/ConfigurationSettings.jsx";
import Register from "./components/Registration.jsx";
import ForgotPassword from "./pages/ForgotPassword.jsx";
import SetNewPassword from "./pages/SetNewPassword.jsx";
import Login from "./components/LoginContainer.jsx";
import CreateATask from "./pages/Create-a-task.jsx";
import Profile from "./pages/Profile.jsx";
import Devices from "./pages/Devices.jsx";
import RemoteRuns from "./pages/RemoteRuns.jsx";
import PublicSite from "./pages/PublicSite.jsx";
import DockerSetup from "./pages/DockerSetup.jsx";

/**
 * Central router.
 *
 * Decisions:
 * - Keep lowercase primary routes.
 * - Keep compatibility aliases where useful.
 * - Route /registration and /register to the same Register page.
 * - Do not introduce a second competing Registration page component.
 */
function App() {
  if (import.meta.env.MODE === "website") return <PublicSite />;
  return (
    <Router>
      <Routes>
        <Route path="/" element={<TitlePage />} />
        <Route path="/about" element={<About />} />
        <Route path="/contact" element={<Contact />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/setup" element={<DockerSetup />} />
        <Route path="/confirmation" element={<Confirmation />} />
        <Route path="/configuration-settings" element={<ConfigurationSettings />} />
        <Route path="/running-test" element={<TestPage />} />
        <Route path="/running-test/:runId" element={<TestPage />} />
        <Route path="/login" element={<Login />} />
        <Route path="/Login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/Register" element={<Register />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/set-new-password" element={<SetNewPassword />} />
        <Route path="/reset-password" element={<SetNewPassword />} />
        <Route path="/create-a-task" element={<CreateATask />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/devices" element={<Devices />} />
        <Route path="/remote-runs" element={<RemoteRuns />} />
      </Routes>
    </Router>
  );
}

export default App;