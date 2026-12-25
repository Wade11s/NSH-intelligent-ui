/**
 * Web host module for the TSX artifact host (Issue #27 / IU-052).
 *
 * NSH's web runtime renders the host TSX app into `#app`; this module owns the
 * cross-origin sandboxed iframe that shows the compiled artifact. It:
 *  - reads the artifact server URL (loopback only; `?artifactServer=` override),
 *  - POSTs TSX source to `/api/artifacts`,
 *  - creates `<iframe sandbox="allow-scripts allow-same-origin" src="...">`,
 *  - sends `iui:init` / `iui:data` with targetOrigin = artifact origin (never "*"),
 *  - validates `event.origin === artifactOrigin` and `event.source === iframe.contentWindow`,
 *  - forwards `iui:ready` / `iui:ack` / `iui:error` to the TSX app via
 *    `player.hostEvent("artifact:message", message)`.
 */

const DEFAULT_ARTIFACT_SERVER = "http://127.0.0.1:8792";

function normalizeLoopbackServer(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]" && host !== "::1") {
    return null;
  }
  if (url.username.length > 0 || url.password.length > 0) return null;
  return url.origin;
}

function resolveArtifactServer() {
  try {
    const params = new URLSearchParams(window.location.search);
    const override = normalizeLoopbackServer(params.get("artifactServer"));
    if (override) return override;
  } catch {
    // Ignore malformed location.search.
  }
  return DEFAULT_ARTIFACT_SERVER;
}

function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function createHost(player) {
  const serverUrl = resolveArtifactServer();
  const parentOrigin = window.location.origin;

  let overlay = null;
  let iframe = null;
  let artifactOrigin = null;
  let artifactId = "";
  let artifactUrl = "";
  let loadId = null;
  let readyReceived = false;
  let readyCount = 0;
  let ackCount = 0;
  let lastAck = null;
  let reloadDetected = false;
  let initTimer = null;
  let initAttempts = 0;
  let resizeObserver = null;
  let observedSlot = null;

  function emitToApp(message) {
    try {
      player.hostEvent("artifact:message", message);
    } catch {
      // The app may be disposed; ignore.
    }
  }

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = document.createElement("div");
    overlay.setAttribute("data-artifact-overlay", "true");
    overlay.style.position = "fixed";
    overlay.style.zIndex = "30";
    overlay.style.overflow = "hidden";
    overlay.style.borderRadius = "calc(var(--radius, 12px) - 1px)";
    overlay.style.display = "none";
    overlay.style.background = "transparent";
    (document.body || document.documentElement).append(overlay);
    return overlay;
  }

  function findSlot() {
    return document.querySelector('[data-testid="artifact-frame-slot"]');
  }

  function syncRect() {
    if (!overlay) return;
    const slot = findSlot();
    if (!slot) {
      overlay.style.display = "none";
      return;
    }
    if (observedSlot !== slot) {
      if (resizeObserver) {
        try {
          resizeObserver.disconnect();
        } catch {
          // Ignore.
        }
      }
      observedSlot = slot;
      if (typeof ResizeObserver === "function") {
        resizeObserver = new ResizeObserver(() => syncRect());
        resizeObserver.observe(slot);
      }
    }
    const rect = slot.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      overlay.style.display = "none";
      return;
    }
    overlay.style.display = "block";
    overlay.style.left = `${Math.round(rect.left + 1)}px`;
    overlay.style.top = `${Math.round(rect.top + 1)}px`;
    overlay.style.width = `${Math.max(0, Math.round(rect.width - 2))}px`;
    overlay.style.height = `${Math.max(0, Math.round(rect.height - 2))}px`;
  }

  window.addEventListener("resize", syncRect);
  window.addEventListener("scroll", syncRect, true);

  function clearInitTimer() {
    if (initTimer !== null) {
      window.clearTimeout(initTimer);
      initTimer = null;
    }
  }

  function sendInit() {
    if (!iframe || !artifactOrigin || readyReceived) return;
    if (initAttempts >= 25) return;
    initAttempts += 1;
    try {
      iframe.contentWindow.postMessage(
        {
          type: "iui:init",
          payload: { artifactId, parentOrigin },
        },
        artifactOrigin,
      );
    } catch {
      // Ignore postMessage races while the iframe is navigating.
    }
    clearInitTimer();
    initTimer = window.setTimeout(sendInit, 200);
  }

  function startInitRetries() {
    clearInitTimer();
    initAttempts = 0;
    sendInit();
  }

  function resetIframe() {
    clearInitTimer();
    if (iframe) {
      try {
        iframe.remove();
      } catch {
        // Ignore.
      }
    }
    iframe = null;
    artifactOrigin = null;
    artifactId = "";
    artifactUrl = "";
    loadId = null;
    readyReceived = false;
    readyCount = 0;
    ackCount = 0;
    lastAck = null;
    reloadDetected = false;
    initAttempts = 0;
    if (overlay) overlay.style.display = "none";
  }

  window.addEventListener("message", (event) => {
    if (!iframe) return;
    if (event.source !== iframe.contentWindow) return;
    if (!artifactOrigin || event.origin !== artifactOrigin) return;
    const data = event.data;
    if (!data || typeof data !== "object" || typeof data.type !== "string") return;
    if (data.type === "iui:ready") {
      if (typeof data.loadId !== "string" || data.loadId.length === 0) return;
      readyReceived = true;
      clearInitTimer();
      readyCount += 1;
      if (loadId === null) {
        loadId = data.loadId;
      } else if (data.loadId !== loadId) {
        reloadDetected = true;
        loadId = data.loadId;
      }
      emitToApp(data);
      return;
    }
    if (data.type === "iui:ack") {
      if (typeof data.count !== "number" || typeof data.chars !== "number") return;
      ackCount += 1;
      lastAck = data;
      emitToApp(data);
      return;
    }
    if (data.type === "iui:error") {
      if (typeof data.message !== "string") return;
      emitToApp(data);
    }
  });

  function state() {
    return {
      ok: true,
      serverUrl,
      artifactOrigin,
      artifactId,
      artifactUrl,
      loadId,
      readyReceived,
      readyCount,
      ackCount,
      lastAck,
      reloadDetected,
      hasIframe: !!iframe,
    };
  }

  async function compile(args) {
    const tsx = args && typeof args.tsx === "string" ? args.tsx : "";
    if (tsx.trim().length === 0) {
      return { ok: false, error: "Artifact source is empty" };
    }
    let response;
    try {
      response = await fetch(`${serverUrl}/api/artifacts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tsx }),
        credentials: "omit",
      });
    } catch (error) {
      return {
        ok: false,
        error: `Artifact server request failed: ${String(error && error.message ? error.message : error)}`,
      };
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok || !payload || payload.ok !== true) {
      const message =
        payload && typeof payload.error === "string"
          ? payload.error
          : `Artifact server HTTP ${response.status}`;
      return { ok: false, error: message };
    }
    const origin = serverUrl;
    const url = `${origin}/artifact/${payload.id}/`;
    resetIframe();
    artifactOrigin = origin;
    artifactId = String(payload.id);
    artifactUrl = url;
    const container = ensureOverlay();
    const frame = document.createElement("iframe");
    frame.setAttribute("data-testid", "artifact-frame");
    frame.setAttribute("data-artifact-id", artifactId);
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
    frame.setAttribute("title", "TSX artifact preview");
    frame.style.width = "100%";
    frame.style.height = "100%";
    frame.style.border = "0";
    frame.style.display = "block";
    frame.style.background = "transparent";
    frame.addEventListener("load", () => {
      syncRect();
      startInitRetries();
    });
    frame.addEventListener("error", () => {
      emitToApp({ type: "iui:error", message: "Artifact iframe failed to load" });
    });
    frame.src = url;
    iframe = frame;
    container.append(frame);
    syncRect();
    window.setTimeout(syncRect, 80);
    window.setTimeout(syncRect, 300);
    return {
      ok: true,
      id: payload.id,
      bundleBytes: payload.bundleBytes,
      bundleJsBytes: payload.bundleJsBytes,
      packageBytes: payload.packageBytes,
      warnings: Array.isArray(payload.warnings) ? payload.warnings : [],
      cached: payload.cached === true,
      artifactUrl: url,
      artifactOrigin: origin,
    };
  }

  async function waitForReady(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (!readyReceived && Date.now() < deadline) {
      await sleep(40);
    }
    return readyReceived;
  }

  async function stream(args) {
    if (!iframe || !artifactOrigin) {
      return { ok: false, error: "No artifact is running" };
    }
    const requested = args && typeof args.count === "number" ? Math.floor(args.count) : 5;
    const count = Math.max(1, Math.min(20, requested));
    const delayMs =
      args && typeof args.delayMs === "number" && Number.isFinite(args.delayMs)
        ? Math.max(0, Math.min(1000, Math.floor(args.delayMs)))
        : 70;
    const ready = await waitForReady(4000);
    if (!ready) {
      return { ok: false, error: "Artifact did not become ready" };
    }
    const baseline = ackCount;
    for (let step = 1; step <= count; step += 1) {
      try {
        iframe.contentWindow.postMessage(
          {
            type: "iui:data",
            payload: { step, text: `chunk ${step}` },
          },
          artifactOrigin,
        );
      } catch {
        return { ok: false, error: "Could not post update to artifact" };
      }
      if (delayMs > 0) await sleep(delayMs);
    }
    const deadline = Date.now() + 2500;
    while (ackCount < baseline + count && Date.now() < deadline) {
      await sleep(30);
    }
    return {
      ok: true,
      sent: count,
      loadId,
      artifactId,
      artifactOrigin,
      readyCount,
      ackCount,
      acksReceived: ackCount - baseline,
      reloadDetected,
    };
  }

  async function post(args) {
    if (!iframe || !artifactOrigin) return { ok: false, error: "No artifact is running" };
    const ready = await waitForReady(4000);
    if (!ready) return { ok: false, error: "Artifact did not become ready" };
    const payload = args && typeof args === "object" ? args.payload : args;
    try {
      iframe.contentWindow.postMessage({ type: "iui:data", payload }, artifactOrigin);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: String(error && error.message ? error.message : error),
      };
    }
  }

  return {
    call(name, args) {
      switch (name) {
        case "artifact.compile":
          return compile(args || {});
        case "artifact.stream":
          return stream(args || {});
        case "artifact.post":
          return post(args || {});
        case "artifact.state":
          return Promise.resolve(state());
        case "artifact.reset":
          resetIframe();
          return Promise.resolve({ ok: true });
        default:
          return Promise.reject(new Error(`Unknown artifact host function: ${String(name)}`));
      }
    },
    post(name, args) {
      if (name === "artifact.post") {
        void post(args || {});
      }
    },
  };
}
