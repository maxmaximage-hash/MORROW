import { useCallback, useEffect, useRef, useState } from "react";
import { createLicenseMonitor } from "./session-controller.mjs";

export function reportLicenseInvalid(license, metadata = {}) {
  window.dispatchEvent(new CustomEvent("morrow:license-invalid", { detail: { license: license || {}, ...metadata } }));
}

export function useLicenseSession(request, monitorOptions = {}) {
  const [snapshot, setSnapshot] = useState({ status: null, checking: true, everAuthorized: false });
  const monitorRef = useRef(null);
  const acceptedAtRef = useRef(-Infinity);
  const previousValidityRef = useRef(null);
  if (!monitorRef.current) monitorRef.current = createLicenseMonitor({ ...monitorOptions, request, onChange: (next) => {
    if (next.status?.valid && !next.status.offline) acceptedAtRef.current = performance.timeOrigin + performance.now();
    setSnapshot(next);
  } });

  useEffect(() => {
    const monitor = monitorRef.current;
    const invalid = (event) => {
      const metadata = event.detail || {};
      // Chromium may round both timestamps into the same precision bucket.
      // An ambiguous same-tick denial must be verified against the current
      // authority instead of invalidating a just-accepted replacement license.
      if (Number.isFinite(metadata.requestStartedAt) && metadata.requestStartedAt <= acceptedAtRef.current) {
        void monitor.refresh();
        return;
      }
      monitor.invalidate(metadata.license || metadata, { expectedEpoch: metadata.requestEpoch });
    };
    const wake = () => { if (document.visibilityState === "visible") void monitor.wake(); };
    const originalFetch = window.fetch;
    const guardedFetch = async (...args) => {
      const requestEpoch = monitor.epoch();
      const response = await originalFetch(...args);
      if (response.status === 423) {
        const result = await response.clone().json().catch(() => ({}));
        reportLicenseInvalid(result.license || { message: result.error }, { requestEpoch });
      }
      return response;
    };
    window.fetch = guardedFetch;
    window.addEventListener("morrow:license-invalid", invalid);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    monitor.start();
    return () => {
      monitor.stop();
      if (window.fetch === guardedFetch) window.fetch = originalFetch;
      window.removeEventListener("morrow:license-invalid", invalid);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, []);

  useEffect(() => {
    if (snapshot.status?.valid && previousValidityRef.current === false) window.dispatchEvent(new Event("morrow:license-restored"));
    previousValidityRef.current = snapshot.status?.valid ?? null;
  }, [snapshot.status?.valid]);

  const accept = useCallback((result) => monitorRef.current.accept(result), []);
  const refresh = useCallback(() => monitorRef.current.refresh(), []);
  return { licenseStatus: snapshot.status, licenseChecking: snapshot.checking, everAuthorized: snapshot.everAuthorized, acceptLicense: accept, refreshLicense: refresh };
}
