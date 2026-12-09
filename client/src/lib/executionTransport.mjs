export const usesLocalDocker = import.meta.env?.VITE_LOCAL_EXECUTION === "true";
const LOCAL_BASE = "http://127.0.0.1:5001";

export function isExecutionPath(path) {
  return /^\/api\/(runs|docker|windows-vm|storage)(\/|\?|$)/.test(path) || path === "/api/health";
}

// Only execution requests leave the website. Account cookies never go to localhost.
// Obtain authorization per request so logout/account switching cannot reuse a cached identity.
export async function executionFetch(input, options = {}) {
  if (!usesLocalDocker) return fetch(input, options);
  const url = new URL(input, location.origin);
  if (url.origin !== location.origin || !isExecutionPath(url.pathname)) return fetch(input, options);
  return localAuthorizedFetch(`${url.pathname}${url.search}`, options);
}

export async function localAuthorizedFetch(path, options = {}) {
  const signal = options.signal || AbortSignal.timeout(15000);
  const response = await fetch(`${LOCAL_BASE}/api/connection/challenge`, {
    signal, credentials: "omit", redirect: "error", cache: "no-store",
  });
  const challengeData = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(challengeData.message || "Start the updated DockVision Docker package to connect this PC.");
  const token = challengeData.challenge;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) throw new Error("Update the DockVision Docker package: permission-based connection is unavailable.");
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const tokenHash = [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const authorization = await fetch("/api/local-execution/ticket", {
    method: "POST", credentials: "include", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tokenHash }),
  });
  const data = await authorization.json().catch(() => ({}));
  if (!authorization.ok) throw new Error(data.message || "Sign in again to authorize local execution.");
  if (typeof data.ticket !== "string" || !data.ticket) throw new Error("The website did not return account authorization. Sign in again and retry the connection.");
  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("X-DockVision-Ticket", data.ticket);
  return fetch(`${LOCAL_BASE}${path}`, {
    ...options, signal, headers, credentials: "omit", redirect: "error", cache: "no-store",
  });
}