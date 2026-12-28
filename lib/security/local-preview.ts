const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function isLoopbackHostname(hostname: string) {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase().replace(/^\[|\]$/g, ""));
}

/**
 * Local preview lets a loopback browser use the studio without a Firebase
 * session during development. Production builds never enable this path.
 */
export function isLocalPreviewEnabled() {
  return process.env.NODE_ENV !== "production" && process.env.CIRKITRA_LOCAL_PREVIEW === "true";
}

/** The local preview reads the owner's own projects when an owner UID is configured. */
export function localPreviewUserId() {
  return process.env.CIRKITRA_OWNER_UID?.trim() || "local-preview";
}

function isLoopbackHostHeader(host: string | null | undefined) {
  if (!host || /[\s/@?#\\]/.test(host)) return false;
  try {
    const url = new URL(`http://${host}`);
    return !url.username && !url.password && url.pathname === "/" && isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

/** True only for a development request whose URL and Host header stay on loopback. */
export function isLocalPreviewRequest(request: Request) {
  if (!isLocalPreviewEnabled()) return false;
  let requestHostname: string;
  try {
    requestHostname = new URL(request.url).hostname;
  } catch {
    return false;
  }
  if (!isLoopbackHostname(requestHostname)) return false;
  const host = request.headers.get("host");
  return host ? isLoopbackHostHeader(host) : true;
}

/** Server-component counterpart for getFirebaseSession, using the incoming Host header. */
export function isLocalPreviewHostHeader(host: string | null | undefined) {
  return isLocalPreviewEnabled() && isLoopbackHostHeader(host);
}
