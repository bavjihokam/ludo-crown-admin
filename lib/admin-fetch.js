"use client";

const TOKEN_KEY = "ludo_crown_admin_session_token_v73";

export function getAdminToken() {
  if (typeof window === "undefined") return "";
  try {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function setAdminToken(token) {
  if (typeof window === "undefined") return;
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {}
}

export function clearAdminToken() {
  setAdminToken("");
}

export async function adminFetchJson(url, options = {}) {
  const token = getAdminToken();
  const headers = {
    ...(options.headers || {}),
    ...(token ? { "X-Admin-Token": token } : {})
  };
  try {
    const res = await fetch(url, { cache: "no-store", ...options, headers });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { ok: false, error: `Server returned HTTP ${res.status}` };
    }
    if (!res.ok && data.ok !== false) {
      return { ok: false, status: res.status, error: data.error || `HTTP ${res.status}` };
    }
    return { ...data, status: res.status };
  } catch (err) {
    return { ok: false, status: 0, error: err?.message || "Network error" };
  }
}
