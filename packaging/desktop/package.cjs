const fs = require("node:fs");
const path = require("node:path");

// Build a source distribution without credentials, VM disks, node_modules or run data.
function prepareDesktopPackage(destination, root = path.resolve(__dirname, "../..")) {
  if (!destination) throw new Error("Supply a new destination outside the repository.");
  root = fs.realpathSync(root);
  const target = path.resolve(destination);
  if (fs.existsSync(target)) throw new Error("Destination must not exist.");
  const resolved = path.join(fs.realpathSync(path.dirname(target)), path.basename(target));
  const relative = path.relative(root, resolved);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) {
    throw new Error("Destination must be outside the repository.");
  }
  const files = ["package.json", "package-lock.json", "client/package.json", "server/package.json",
    "server/routes/RunLaunchRoutes.js", "server/routes/RunAccessRoutes.js", "docs/execution-ownership.md"];
  function collect(directory, allowed) {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory() && entry.name === "test-script") collect(file, allowed);
      else if (entry.isFile() && allowed(entry.name)) files.push(file);
    }
  }
  collect("server/execution", (name) => name.endsWith(".js"));
  collect("server/lib", (name) => name.endsWith(".js"));
  collect("packaging/desktop", (name) => ["Dockerfile", "Dockerfile.dockerignore", "compose.yml", "windows.yml", ".env.example", "README.md", "validate.cjs"].includes(name));
  for (const file of files) {
    const source = path.join(root, file);
    if (!fs.lstatSync(source).isFile() || fs.realpathSync(source) !== source) throw new Error(`Unsafe source: ${file}`);
  }
  fs.mkdirSync(target);
  for (const file of files) {
    const output = path.join(target, file);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(path.join(root, file), output);
  }
  return target;
}
if (require.main === module) console.log(prepareDesktopPackage(process.argv[2]));
module.exports = { prepareDesktopPackage };