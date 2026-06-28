// Google Identity Services (GIS) OAuth "token model" wrapper. Browser-only, no
// client secret — the app receives short-lived access tokens it uses to call
// Drive directly. The GIS global is untyped, so we declare the minimal surface
// we use (same convention as speech.ts / autosave.ts).

const GIS_SRC = "https://accounts.google.com/gsi/client";
const SCOPES = ["https://www.googleapis.com/auth/drive.file", "openid", "email", "profile"].join(
  " ",
);

export interface UserProfile {
  email: string;
  name: string;
  picture?: string;
}

export interface AuthSession {
  accessToken: string;
  expiresAt: number; // epoch ms (with a safety skew already applied)
  profile: UserProfile;
}

export class AuthError extends Error {}
/** User dismissed the sign-in popup. */
export class AuthCancelledError extends AuthError {}
/** Silent re-auth failed — the UI should prompt an interactive sign-in. */
export class AuthExpiredError extends AuthError {}

// --- minimal GIS typings ---
interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}
interface TokenClient {
  callback: (resp: TokenResponse) => void;
  error_callback?: (err: { type?: string; message?: string }) => void;
  requestAccessToken(overrides?: { prompt?: string }): void;
}
interface GoogleOauth2 {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    callback: (resp: TokenResponse) => void;
  }): TokenClient;
  revoke(token: string, done?: () => void): void;
}

function oauth2(): GoogleOauth2 | undefined {
  return (window as unknown as { google?: { accounts?: { oauth2?: GoogleOauth2 } } }).google
    ?.accounts?.oauth2;
}

let tokenClient: TokenClient | null = null;
let session: AuthSession | null = null;
let inFlight: Promise<{ accessToken: string; expiresAt: number }> | null = null;

/** Inject the GIS script once and resolve when the oauth2 API is ready. */
export function loadGis(): Promise<void> {
  if (oauth2()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const fail = () => reject(new AuthError("Failed to load Google sign-in."));
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GIS_SRC}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", fail);
      return;
    }
    const s = document.createElement("script");
    s.src = GIS_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = fail;
    document.head.appendChild(s);
  });
}

export function initAuth(clientId: string): void {
  const o = oauth2();
  if (!o) throw new AuthError("Google sign-in is not loaded yet.");
  tokenClient = o.initTokenClient({
    client_id: clientId,
    scope: SCOPES,
    callback: () => {}, // replaced per-request below
  });
}

function requestAccessToken(opts: {
  interactive: boolean;
}): Promise<{ accessToken: string; expiresAt: number }> {
  const client = tokenClient;
  if (!client) return Promise.reject(new AuthError("Auth not initialized."));
  if (inFlight) return inFlight;

  inFlight = new Promise((resolve, reject) => {
    const failure = (message: string) =>
      reject(opts.interactive ? new AuthCancelledError(message) : new AuthExpiredError(message));

    client.callback = (resp) => {
      inFlight = null;
      if (resp.error || !resp.access_token) {
        failure(resp.error_description || resp.error || "Authorization failed.");
        return;
      }
      // ~1h token, no refresh token; keep a 60s safety skew.
      const expiresAt = Date.now() + (resp.expires_in ?? 3600) * 1000 - 60_000;
      resolve({ accessToken: resp.access_token, expiresAt });
    };
    client.error_callback = (err) => {
      inFlight = null;
      failure(err.message || "Sign-in was cancelled.");
    };

    // prompt '' shows UI as needed (must be in a user gesture); 'none' = silent.
    client.requestAccessToken({ prompt: opts.interactive ? "" : "none" });
  });
  return inFlight;
}

export async function fetchUserInfo(accessToken: string): Promise<UserProfile> {
  const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new AuthError("Could not fetch your Google profile.");
  const data = (await res.json()) as { email?: string; name?: string; picture?: string };
  return {
    email: data.email ?? "",
    name: data.name ?? data.email ?? "there",
    picture: data.picture,
  };
}

/** Interactive sign-in: must be called from a user gesture (popup). */
export async function signIn(): Promise<AuthSession> {
  const { accessToken, expiresAt } = await requestAccessToken({ interactive: true });
  const profile = await fetchUserInfo(accessToken);
  session = { accessToken, expiresAt, profile };
  return session;
}

/** Silent refresh; throws AuthExpiredError if it needs interaction. */
export async function forceRefresh(): Promise<string> {
  const { accessToken, expiresAt } = await requestAccessToken({ interactive: false });
  if (session) session = { ...session, accessToken, expiresAt };
  return accessToken;
}

export async function getValidToken(): Promise<string> {
  if (session && Date.now() < session.expiresAt) return session.accessToken;
  return forceRefresh();
}

export function currentSession(): AuthSession | null {
  return session;
}

export async function signOut(): Promise<void> {
  const o = oauth2();
  const token = session?.accessToken;
  session = null;
  if (o && token) await new Promise<void>((resolve) => o.revoke(token, () => resolve()));
}
