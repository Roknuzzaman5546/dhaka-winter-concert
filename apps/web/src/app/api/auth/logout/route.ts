import { cookies } from "next/headers";
import { NextResponse } from "next/server";

// Server-only address of the API (same rule as the /api proxy:
// inside Docker, localhost would mean this container).
const API_URL =
  process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

export async function POST() {
  const token = cookies().get("token")?.value;
  const refreshToken = cookies().get("refresh_token")?.value;
  // Tell the API to revoke the refresh token, so the session
  // cannot be revived. If that call fails the session is already
  // dead from the browser's side, so logout still succeeds.
  try {
    await fetch(`${API_URL}/auth/logout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(refreshToken ? { refreshToken } : {}),
      cache: "no-store",
    });
  } catch {
    // Logout must not fail because the API could not be reached.
  }
  const response = NextResponse.json({ ok: true });
  response.cookies.set("token", "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  response.cookies.set("refresh_token", "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
