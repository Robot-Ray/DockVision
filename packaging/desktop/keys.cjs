// Operator-only: emit configuration without writing keys into the repository.
const { generateKeyPairSync } = require("node:crypto");
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
console.log("PRIVATE website setting DOCKVISION_LOCAL_SIGNING_KEY (store in deployment secrets):");
console.log(Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64"));
console.log("PUBLIC package setting DOCKVISION_WEBSITE_PUBLIC_KEY:");
console.log(Buffer.from(publicKey.export({ type: "spki", format: "pem" })).toString("base64"));