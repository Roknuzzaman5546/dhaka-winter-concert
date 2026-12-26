"use client";

import { useEffect } from "react";

// Keeps a signed-in session alive: the access token lasts 15
// minutes, so this asks the proxy for a fresh pair every 14
// minutes while the app is open. Failures are ignored here on
// purpose — when there is no session the refresh simply 401s,
// and a real request that 401s refreshes once and retries (see
// lib/api.ts), redirecting to sign-in only if that fails too.
// The component never reads any cookie: both are httpOnly.
export default function SessionRefresh() {
  useEffect(() => {
    const timer = setInterval(() => {
      fetch("/api/auth/refresh", { method: "POST" }).catch(() => undefined);
    }, 14 * 60 * 1000);
    return () => clearInterval(timer);
  }, []);
  return null;
}
