import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";

// Server-only address of the API. Inside Docker this must be the
// compose service name (http://api:3001): localhost here means the
// web container itself, so the public browser address
// (http://localhost:3001) would never connect. The browser-side
// code keeps using NEXT_PUBLIC_API_URL, where localhost is right.
const API_URL =
  process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

const ACCESS_TOKEN_MAX_AGE = 15 * 60; // 15 minutes, same as the API
const REFRESH_TOKEN_MAX_AGE = 7 * 24 * 60 * 60; // 7 days, same as the API

function setAuthCookies(response: NextResponse, accessToken: string, refreshToken: string) {
  response.cookies.set("token", accessToken, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: ACCESS_TOKEN_MAX_AGE,
  });
  // httpOnly, so browser JavaScript can never read the refresh
  // token; only this proxy sends it on to the API.
  response.cookies.set("refresh_token", refreshToken, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: REFRESH_TOKEN_MAX_AGE,
  });
}

function clearAuthCookies(response: NextResponse) {
  response.cookies.set("token", "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  response.cookies.set("refresh_token", "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
}

async function proxy(request: NextRequest, path: string[], method: string) {
  const url = new URL(request.url);
  const joined = path.join("/");
  const target = `${API_URL}/${joined}${url.search}`;
  const token = cookies().get("token")?.value;

  const headers: Record<string, string> = {};
  const contentType = request.headers.get("content-type");
  if (contentType) headers["content-type"] = contentType;
  const idempotencyKey = request.headers.get("Idempotency-Key");
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  if (token) headers["Authorization"] = `Bearer ${token}`;

  let body: BodyInit | undefined;
  if (method !== "GET" && method !== "HEAD") {
    const text = await request.text();
    if (text) body = text;
  }

  // The refresh and logout calls carry the refresh token in the
  // body, but the browser never holds it: it lives in the
  // httpOnly `refresh_token` cookie, so this proxy reads it out
  // and puts it in the request to the API. It never goes in a
  // URL or a log.
  if ((joined === "auth/refresh" || joined === "auth/logout") && method === "POST") {
    const refreshToken = cookies().get("refresh_token")?.value;
    if (refreshToken) {
      let parsed: Record<string, unknown> = {};
      if (typeof body === "string" && body.length > 0) {
        try {
          parsed = JSON.parse(body) as Record<string, unknown>;
        } catch {
          parsed = {};
        }
      }
      if (typeof parsed.refreshToken !== "string") parsed.refreshToken = refreshToken;
      body = JSON.stringify(parsed);
      headers["content-type"] = "application/json";
    }
  }

  let upstream: Response;
  try {
    upstream = await fetch(target, { method, headers, body, cache: "no-store" });
  } catch {
    return NextResponse.json({ message: "The server could not be reached. Please try again." }, { status: 502 });
  }

  const text = await upstream.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  // Login and refresh return a fresh token pair. Strip the
  // refresh token from the body before it reaches the browser —
  // browser JavaScript must never see it — and store both tokens
  // as httpOnly cookies on the response that is actually sent.
  if ((joined === "auth/login" || joined === "auth/refresh") && upstream.ok && data && typeof data === "object") {
    const pair = data as { accessToken?: unknown; refreshToken?: unknown };
    if (typeof pair.accessToken === "string" && typeof pair.refreshToken === "string") {
      // Capture the values first: `pair` is the same object as
      // `data`, so deleting the refresh token below would also
      // clear it from `pair` and the cookie would be set empty.
      const accessToken = pair.accessToken;
      const refreshToken = pair.refreshToken;
      delete (data as { refreshToken?: unknown }).refreshToken;
      const response = NextResponse.json(data, { status: upstream.status });
      setAuthCookies(response, accessToken, refreshToken);
      return response;
    }
  }

  const response = NextResponse.json(data, { status: upstream.status });

  // Logout: the session is over either way, so clear both
  // cookies even if the API call failed.
  if (joined === "auth/logout") {
    clearAuthCookies(response);
  }
  return response;
}

export async function GET(request: NextRequest, { params }: { params: { path: string[] } }) {
  return proxy(request, params.path, "GET");
}

export async function POST(request: NextRequest, { params }: { params: { path: string[] } }) {
  return proxy(request, params.path, "POST");
}

export async function DELETE(request: NextRequest, { params }: { params: { path: string[] } }) {
  return proxy(request, params.path, "DELETE");
}

export async function PUT(request: NextRequest, { params }: { params: { path: string[] } }) {
  return proxy(request, params.path, "PUT");
}

export async function PATCH(request: NextRequest, { params }: { params: { path: string[] } }) {
  return proxy(request, params.path, "PATCH");
}
