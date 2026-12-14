"use client";

import axios, {
  AxiosError,
  type AxiosInstance,
  type InternalAxiosRequestConfig,
} from "axios";

import { authSnapshot, useAuthStore } from "@/lib/auth-store";
import type { AccessTokenResponse } from "@/types/api";

export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1";

export const api: AxiosInstance = axios.create({
  baseURL: API_URL,
  headers: { "Content-Type": "application/json" },
  timeout: 120_000,
});

api.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const token = authSnapshot().accessToken;
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

/**
 * Routes where a 401 means "these credentials are wrong", not "this access
 * token expired", so refreshing and retrying is pointless.
 *
 * Matched as an explicit list rather than a `/auth/` prefix test: every other
 * route under /auth/ -- me, me/avatar, change-password, logout -- carries an
 * ordinary access token and MUST refresh like any other call. Treating the
 * whole prefix as un-refreshable made the settings page fail hard the moment
 * the 15-minute access token expired.
 */
const NO_REFRESH_ROUTES = [
  "/auth/login",
  "/auth/register",
  "/auth/refresh",
  "/auth/reset-password",
];

/** sessionStorage key the login page reads to say why the visitor is there. */
export const SESSION_EXPIRED_FLAG = "designeye-session-expired";

/** Queue concurrent 401s behind a single refresh so we mint one token, not N. */
let refreshing: Promise<string | null> | null = null;

/**
 * True when the server has refused the refresh token itself. Anything else --
 * no connection, a timeout, a rate limit, a 5xx -- says nothing about the
 * session, and signing someone out on flaky venue Wi-Fi would cost them their
 * place for no security benefit.
 */
function sessionIsOver(error: unknown): boolean {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Drops the stored tokens: a dead access token left in storage would let the
 * auth guard wave the next page through. Emptying the store IS the redirect --
 * every signed-in page sits behind AuthGuard, which answers it with a
 * client-side move to /login. A second, hard navigation here used to race that
 * one; WebKit cancelled whichever lost mid-load. The flag is written first so
 * the login page can say why, whichever way the visitor arrives.
 */
function endSession(): void {
  if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    window.sessionStorage.setItem(SESSION_EXPIRED_FLAG, "1");
  }
  useAuthStore.getState().clear();
}

/**
 * Resolves to a fresh access token, or null once the session is over. Rejects
 * when the refresh could not be attempted, which leaves the session as it was.
 */
async function refreshAccessToken(): Promise<string | null> {
  const { refreshToken } = authSnapshot();
  if (!refreshToken) {
    endSession();
    return null;
  }
  try {
    const { data } = await axios.post<AccessTokenResponse>(
      `${API_URL}/auth/refresh`,
      { refresh_token: refreshToken },
      { headers: { "Content-Type": "application/json" } },
    );
    useAuthStore.getState().setAccessToken(data.access_token);
    return data.access_token;
  } catch (error) {
    if (!sessionIsOver(error)) throw error;
    endSession();
    return null;
  }
}

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as
      | (InternalAxiosRequestConfig & { _retried?: boolean })
      | undefined;

    const path = original?.url ?? "";
    const isCredentialCall = NO_REFRESH_ROUTES.some((route) => path.includes(route));
    if (
      error.response?.status !== 401 ||
      !original ||
      original._retried ||
      isCredentialCall
    ) {
      return Promise.reject(error);
    }

    original._retried = true;
    refreshing = refreshing ?? refreshAccessToken().finally(() => {
      refreshing = null;
    });

    let token: string | null;
    try {
      token = await refreshing;
    } catch (refreshError) {
      // Surfaces as "Cannot reach the server" rather than as the 401.
      return Promise.reject(refreshError);
    }
    if (!token) return Promise.reject(error);

    original.headers.Authorization = `Bearer ${token}`;
    return api(original);
  },
);

/** Pull a readable message out of a FastAPI error body. */
export function apiErrorMessage(error: unknown, fallback = "Something went wrong."): string {
  if (axios.isAxiosError(error)) {
    const detail = (error.response?.data as { detail?: unknown } | undefined)?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail) && detail.length > 0) {
      const first = detail[0] as { msg?: string };
      if (first?.msg) return first.msg;
    }
    if (error.code === "ECONNABORTED") return "The request timed out. Please try again.";
    if (!error.response) return "Cannot reach the server. Is the API running?";
  }
  return fallback;
}
