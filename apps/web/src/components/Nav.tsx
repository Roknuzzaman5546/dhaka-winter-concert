"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Me } from "@/lib/types";

export default function Nav() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setMe(data as Me | null))
      .catch(() => setMe(null));
  }, []);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setMe(null);
    router.push("/login");
    router.refresh();
  }

  return (
    <header className="site-header">
      <nav className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" aria-label="Main">
        <Link href="/" className="text-lg font-bold text-white">
          Dhaka Winter Concert
        </Link>
        {me ? (
          <>
            <Link href="/bookings">My bookings</Link>
            {me.role === "ORGANIZER" && <Link href="/dashboard">Organizer dashboard</Link>}
            <span className="ml-auto hidden text-sm text-slate-300 sm:inline">{me.email}</span>
            <button
              type="button"
              onClick={logout}
              className="btn-header"
            >
              Sign out
            </button>
          </>
        ) : (
          <Link href="/login" className="ml-auto">
            Sign in
          </Link>
        )}
      </nav>
    </header>
  );
}
