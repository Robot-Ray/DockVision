import { useEffect, useState } from "react";
import { executionFetch, usesLocalDocker } from "../lib/executionTransport.mjs";

// Never put credentials in image URLs, links, or query strings.
export default function LocalArtifact({ url, image = false, alt, children, download }) {
  const [blobUrl, setBlobUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!usesLocalDocker) return;
    const controller = new AbortController();
    let objectUrl;
    setBlobUrl("");
    setFailed(false);
    executionFetch(url, { signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error("Artifact unavailable");
      const blob = await response.blob();
      if (!controller.signal.aborted) {
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [url]);
  const source = usesLocalDocker ? blobUrl : url;
  if (!source) return <span>{failed ? "Artifact unavailable; reconnect and refresh." : "Loading artifact..."}</span>;
  return image ? <img className="TestPage__screenshot" src={source} alt={alt} /> : <a href={source} download={download} target={download ? undefined : "_blank"} rel="noreferrer">{children}</a>;
}