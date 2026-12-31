"use client";

import { useEffect } from "react";

/**
 * Dev-lab only: the shared `/api/compile` endpoint is auth-gated, and the lab
 * harness bypasses sign-in. Let Studio's existing local-compile fallback handle
 * compile requests in this route without weakening the product endpoint.
 */
export default function DevCompileFallback() {
  useEffect(() => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/compile")) {
        const response = await originalFetch(input, init);
        if (response.status === 401) throw new Error("The dev lab compiles sketches locally.");
        return response;
      }
      return originalFetch(input, init);
    };
    return () => {
      window.fetch = originalFetch;
    };
  }, []);
  return null;
}
