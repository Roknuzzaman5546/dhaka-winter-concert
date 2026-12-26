import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";

// Server-only address of the API. Inside Docker this must be the
// compose service name (http://api:3001): localhost here means the
// web container itself, so the public browser address
// (http://localhost:3001) would never connect. The browser-side
// code keeps using NEXT_PUBLIC_API_URL, where localhost is right.
const API_URL =
  process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

async function proxy(request: NextRequest, path: string[], method: string) {
  const url = new URL(request.url);
  const target = `${API_URL}/${path.join("/")}${url.search}`;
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

  const response = NextResponse.json(data, { status: upstream.status });

  // Login: store the access token in an httpOnly cookie.
  if (path.join("/") === "auth/login" && upstream.ok && data && typeof data === "object") {
    const accessToken = (data as { accessToken?: unknown }).accessToken;
    if (typeof accessToken === "string" && accessToken.length > 0) {
      response.cookies.set("token", accessToken, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 7 * 24 * 60 * 60,
      });
    }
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
