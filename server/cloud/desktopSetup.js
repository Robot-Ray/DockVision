// Configuration only: the website never imports or starts local execution.
const IMAGE_PATTERN = /^ghcr\.io\/robot-ray\/dockvision-local@sha256:[a-f0-9]{64}$/;

function readDesktopImage(value) {
  if (!value) return null;
  if (!IMAGE_PATTERN.test(value)) throw new Error("DOCKVISION_DESKTOP_IMAGE must be a pinned DockVision release digest.");
  return value;
}

function createDesktopCompose({ origin, desktopImage }) {
  const website = new URL(origin);
  if (website.protocol !== "https:" || website.origin !== origin || website.username || website.password || origin.includes("$")) {
    throw new Error("A bare HTTPS website origin is required.");
  }
  if (!readDesktopImage(desktopImage)) throw new Error("A published desktop image is required.");
  const storage = "C:/DockVision/Desktop/windows";
  const shared = "C:/DockVision/Desktop/artifacts";
  return {
    name: "dockvision-desktop",
    services: {
      execution: {
        image: desktopImage, platform: "linux/amd64", pull_policy: "missing",
        restart: "no", init: true, read_only: true,
        cap_drop: ["ALL"], security_opt: ["no-new-privileges:true"], tmpfs: ["/tmp"],
        ports: ["127.0.0.1:5001:5001"],
        environment: {
          DOCKVISION_WEBSITE_ORIGIN: origin,
          COMPOSE_PROJECT_NAME: "dockvision-desktop-vm",
          DOCKVISION_VM_PROJECT: "dockvision-desktop-vm",
          DOCKVISION_VM_STORAGE_SOURCE: storage,
          DOCKVISION_VM_SHARED_SOURCE: shared,
        },
        volumes: [
          "/var/run/docker.sock:/var/run/docker.sock:ro",
          { type: "bind", source: shared, target: "/data/shared", bind: { create_host_path: false } },
          { type: "bind", source: storage, target: "/data/os", read_only: true, bind: { create_host_path: false } },
          "connection:/data/connection",
        ],
        stop_grace_period: "30s",
      },
    },
    volumes: { connection: {} },
  };
}

module.exports = { readDesktopImage, createDesktopCompose };