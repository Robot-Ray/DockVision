const path = require("node:path");
const { createWebsiteApp } = require("./app");

function startWebsite({ env = process.env } = {}) {
  const port = Number(env.PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid website PORT.");
  const app = createWebsiteApp({ frontendRoot: path.resolve(__dirname, "../../client/dist-website") });
  return app.listen(port, "0.0.0.0");
}

if (require.main === module) {
  const server = startWebsite();
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}

module.exports = { startWebsite };