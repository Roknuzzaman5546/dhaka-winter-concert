export class ApiError extends Error {
  status: number;
  body: unknown;

  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

function apiErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "message" in body) {
    const message = (body as { message: unknown }).message;
    if (typeof message === "string") return message;
    if (Array.isArray(message)) return message.join(", ");
  }
  return fallback;
}

// One refresh call shared by every request that 401s at the same
// time, so a burst of expired requests does not rotate the token
// several times over. The promise clears itself once it settles.
let refreshInFlight: Promise<boolean> | null = null;

function tryRefresh(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = fetch("/api/auth/refresh", { method: "POST" })
      .then((res) => res.ok)
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

function redirectToLogin() {
  if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    window.location.href = "/login";
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { headers?: Record<string, string> } = {},
): Promise<T> {
  const url = path.startsWith("/") ? path : `/${path}`;
  const headers = { "Content-Type": "application/json", ...(options.headers ?? {}) };

  async function doFetch(): Promise<Response> {
    return fetch(url, { ...options, headers });
  }

  let res = await doFetch();

  // The access token lives 15 minutes. On a 401, refresh once
  // and retry the same request once — never more, so a broken
  // refresh cannot loop. Login and refresh themselves never
  // retry: a wrong password or a dead refresh token means the
  // user has to sign in again.
  const isAuthCall = url.startsWith("/api/auth/login") || url.startsWith("/api/auth/refresh");
  if (res.status === 401 && !isAuthCall) {
    if (await tryRefresh()) {
      res = await doFetch();
    }
  }

  if (res.status === 401) {
    redirectToLogin();
    throw new ApiError(401, null, "You need to sign in first.");
  }
  let body: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!res.ok) {
    throw new ApiError(res.status, body, apiErrorMessage(body, `Request failed (${res.status}).`));
  }
  return body as T;
}

export async function apiGet<T>(path: string): Promise<T> {
  return apiFetch<T>(path, { method: "GET" });
}

export async function apiPost<T>(path: string, data: unknown, extraHeaders?: Record<string, string>): Promise<T> {
  return apiFetch<T>(path, { method: "POST", body: JSON.stringify(data), headers: extraHeaders });
}
