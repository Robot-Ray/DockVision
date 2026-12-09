export const usesLocalDocker = import.meta.env?.VITE_LOCAL_EXECUTION === "true";
const LOCAL_BASE = "http://127.0.0.1:5001";
const SECRET_KEY = "dockvision-local-secret";

export function localConnectionSecret(value) {
  if (value === undefined) return sessionStorage.getItem(SECRET_KEY) || "";
  if (value && !/^[a-f0-9]{64}$/.test(value)) throw new Error("Paste the 64-character secret from your Docker service.");
  if (value) sessionStorage.setItem(SECRET_KEY, value);
  else sessionStorage.removeItem(SECRET_KEY);
}

export function isExecutionPath(path) {
  return /^\/api\/(runs|docker|windows-vm|storage)(\/|\?|$)/.test(path) || path === "/api/health";
}

// Only execution requests leave the website. Account cookies never go to localhost.
// Obtain authorization per request so logout/account switching cannot reuse a cached identity.
export async function executionFetch(input, options = {}) {
  if (!usesLocalDocker) return fetch(input, options);
  const url = new URL(input, location.origin);
  if (url.origin !== location.origin || !isExecutionPath(url.pathname)) return fetch(input, options);
  const signal = options.signal || AbortSignal.timeout(15000);
  const token = localConnectionSecret();
  if (!token) throw new Error("Connect your local Docker service using the connection secret first.");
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
  return fetch(`${LOCAL_BASE}${url.pathname}${url.search}`, {
    ...options, signal, headers, credentials: "omit", redirect: "error", cache: "no-store",
  });
}