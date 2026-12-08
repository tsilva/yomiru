import { useEffect, useState } from "react";
import { activityChannel, readActivitySnapshot } from "../lib/netflix-activity-protocol.mjs";

export function useNetflixActivity() {
  const [activity, setActivity] = useState(null);
  useEffect(() => {
    let id;
    function request() {
      if (document.visibilityState === "hidden") return;
      id = crypto.randomUUID();
      window.postMessage({ channel: activityChannel, type: "request", id }, location.origin);
    }
    function receive(event) {
      if (event.source !== window || event.origin !== location.origin || event.data?.channel !== activityChannel) return;
      if (event.data.type === "ready") request();
      if (event.data.type === "snapshot" && event.data.id === id && Array.isArray(event.data.rows)) {
        setActivity(readActivitySnapshot(event.data.rows));
      }
    }
    window.addEventListener("message", receive);
    window.addEventListener("focus", request);
    document.addEventListener("visibilitychange", request);
    request();
    return () => {
      window.removeEventListener("message", receive);
      window.removeEventListener("focus", request);
      document.removeEventListener("visibilitychange", request);
    };
  }, []);
  return activity;
}
