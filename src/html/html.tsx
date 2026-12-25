/**
 * Host-gated `<Html>` escape hatch component (SPEC §4.2 rule 4).
 *
 * Not part of `builtinComponents()` and not advertised to the model by
 * default: a host explicitly registers it via `components`. Default mode is
 * `TextView`'s read-only `html` mode over a pre-sanitized fragment; raw HTML
 * never gets `renderCustom`/extensions, so model HTML cannot mount IUI
 * components. `mode="webview"` only runs when the host opts in with
 * `createHtmlComponent({ allowWebview: true })`, wraps the sanitized fragment
 * in a strict CSP document, disables scripts, forces `incognito`, restricts
 * `allowNavigation`, never passes `baseUrl`, and degrades to sanitized HTML
 * when `WebView.available()` is false or `onError` reports access denied /
 * feature unavailable.
 *
 * Platform caveats (see docs/html-escape.md):
 * - Android WebView `incognito` does NOT isolate cookies/localStorage from the
 *   app's other web views.
 * - Windows WebView2 floats above NSH Dialog/Sheet.
 * - Web must never run untrusted code via same-origin `createPlayer`.
 */

import {
  computed,
  effect,
  signal,
  Text,
  View,
  WebView,
  type JSX,
} from "nsh";
import {
  TextView,
  type TextViewLinkPressEvent,
} from "nsh/base";
import {
  defineComponentSpec,
  type ComponentSpec,
} from "../protocol/component-spec";
import {
  createDiagnostic,
  W_PROP_TYPE,
  W_URL_BLOCKED,
} from "../protocol/diagnostics";
import {
  isAllowedLinkUrl,
  isDocumentAnchor,
  normalizeUrl,
  shortenUrl,
} from "../answer/url";
import type {
  ComponentsInput,
  HostComponentImpl,
} from "../answer/types";
import {
  MAX_HTML_CHARS,
  clampHtmlInput,
  resolveHtmlInput,
  sanitizeHtmlForTextView,
} from "./sanitize";
import {
  buildWebviewProps,
  isWebviewUnavailableError,
  resolveHtmlMode,
} from "./webview-props";
import type {
  HtmlComponentOptions,
  HtmlComponentProps,
  HtmlComponentRegistration,
} from "./types";

/**
 * Canonical `Html` spec. `children: "none"` keeps model text/children out;
 * `allowWebview` is intentionally absent so a model attribute is dropped with
 * `W_UNKNOWN_PROP` when the host registers this spec.
 */
export const htmlEscapeSpec: ComponentSpec = defineComponentSpec({
  name: "Html",
  summary:
    "Host-gated HTML fragment rendered read-only (sanitized TextView html mode by default; webview only when the host opts in).",
  props: {
    html: {
      type: "string",
      description: "HTML fragment content, sanitized before rendering.",
    },
    content: {
      type: "string",
      description: "Alias for html when html is not given.",
    },
    mode: {
      type: "enum",
      enum: ["html", "webview"],
      default: "html",
      description:
        "Rendering mode; webview requires explicit host opt-in and otherwise falls back to sanitized html mode.",
    },
  },
  children: "none",
  position: "block",
  restricted: true,
});

function createPlaceholder(): JSX.Element {
  return (
    <View class="rounded-(--radius) border border-border bg-muted p-3">
      <Text class="text-xs text-muted-foreground">No HTML content</Text>
    </View>
  );
}

function readKey(props: HtmlComponentProps): string | undefined {
  if (typeof props.key === "string" && props.key.length > 0) return props.key;
  if (typeof props.id === "string" && props.id.length > 0) return props.id;
  return undefined;
}

function readTestId(props: HtmlComponentProps): string | undefined {
  if (typeof props.id === "string" && props.id.length > 0) return props.id;
  return undefined;
}

/**
 * Create an `<Html>` host component implementation. Options are host-only
 * (never read from model props), so a model cannot self-authorize webview.
 */
export function createHtmlComponent(
  options: HtmlComponentOptions = {},
): HostComponentImpl {
  const allowWebview = options.allowWebview === true;
  const allowedOrigins: readonly string[] = Array.isArray(
    options.allowedWebviewOrigins,
  )
    ? options.allowedWebviewOrigins.slice()
    : [];
  const maxChars =
    typeof options.maxHtmlChars === "number" &&
    Number.isFinite(options.maxHtmlChars) &&
    options.maxHtmlChars > 0
      ? Math.floor(options.maxHtmlChars)
      : MAX_HTML_CHARS;
  const onOpenUrl = options.onOpenUrl;

  return (rawProps: Record<string, any>): JSX.Element => {
    const props = rawProps as HtmlComponentProps;
    const key = readKey(props);
    const testID = readTestId(props);

    const report = (diagnostic: unknown): void => {
      const reporter = props.reportDiagnostic;
      if (typeof reporter !== "function") return;
      try {
        (reporter as (value: unknown) => void)(diagnostic);
      } catch {
        // Diagnostic callbacks must never break rendering.
      }
    };
    const keyField = key !== undefined ? { key } : {};

    // Reactive derived state: reads model props via their getters so stream
    // and state updates re-evaluate sanitization and mode.
    const modeInfo = computed(() => resolveHtmlMode(props.mode, allowWebview));
    const clamped = computed(() =>
      clampHtmlInput(resolveHtmlInput(props.html, props.content), maxChars),
    );
    const sanitized = computed(() => sanitizeHtmlForTextView(clamped().text));
    const isEmpty = computed(() => clamped().text.trim().length === 0);

    let lastDowngraded = false;
    effect(() => {
      const info = modeInfo();
      if (info.downgraded) {
        if (!lastDowngraded) {
          lastDowngraded = true;
          report(
            createDiagnostic(
              W_URL_BLOCKED,
              "WebView mode requires explicit host opt-in; rendering sanitized HTML",
              {
                ...keyField,
                attr: "mode",
                detail: { requested: "webview", fallback: "html" },
              },
            ),
          );
        }
      } else {
        lastDowngraded = false;
      }
    });

    let lastTruncated = false;
    effect(() => {
      const info = clamped();
      if (info.truncated) {
        if (!lastTruncated) {
          lastTruncated = true;
          report(
            createDiagnostic(
              W_PROP_TYPE,
              `HTML content truncated to ${maxChars} characters`,
              {
                ...keyField,
                attr: "html",
                detail: { maxHtmlChars: maxChars, truncated: true },
              },
            ),
          );
        }
      } else {
        lastTruncated = false;
      }
    });

    // WebView availability / fallback state (instance-local, never global).
    const webviewStatus = signal<
      "idle" | "checking" | "available" | "unavailable"
    >("idle");
    let availabilityState: "idle" | "checking" | "available" | "unavailable" =
      "idle";
    let fallbackReported = false;
    let initialPageLoaded = false;

    const reportFallback = (reason: string): void => {
      if (fallbackReported) return;
      fallbackReported = true;
      report(
        createDiagnostic(
          W_URL_BLOCKED,
          "WebView unavailable; showing sanitized HTML fallback",
          {
            ...keyField,
            attr: "mode",
            detail: { fallback: "html", reason },
          },
        ),
      );
    };

    const markUnavailable = (reason: string): void => {
      availabilityState = "unavailable";
      webviewStatus.set("unavailable");
      reportFallback(reason);
    };

    const handleWebviewError = (event: {
      message: string;
      code?: string;
    }): void => {
      if (!isWebviewUnavailableError(event?.code)) return;
      // After the inline page has loaded, ERR_ACCESS_DENIED means allowNavigation
      // refused a specific link navigation, not that WebView is unavailable.
      if (initialPageLoaded && event?.code !== "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") {
        return;
      }
      if (
        availabilityState === "available" ||
        availabilityState === "checking"
      ) {
        markUnavailable(event?.code ?? "unavailable");
      } else {
        reportFallback(event?.code ?? "unavailable");
      }
    };

    effect(() => {
      const info = modeInfo();
      if (info.mode !== "webview") {
        if (availabilityState !== "idle") {
          availabilityState = "idle";
          initialPageLoaded = false;
          webviewStatus.set("idle");
        }
        return;
      }
      if (availabilityState !== "idle") return;
      availabilityState = "checking";
      webviewStatus.set("checking");
      try {
        const result: unknown = WebView.available();
        if (
          result !== null &&
          typeof result === "object" &&
          typeof (result as Promise<boolean>).then === "function"
        ) {
          (result as Promise<boolean>)
            .then((ok) => {
              if (availabilityState !== "checking") return;
              if (ok === true) {
                availabilityState = "available";
                webviewStatus.set("available");
              } else {
                markUnavailable("WebView.available() returned false");
              }
            })
            .catch(() => {
              if (availabilityState !== "checking") return;
              markUnavailable("WebView.available() rejected");
            });
        } else if (result === true) {
          availabilityState = "available";
          webviewStatus.set("available");
        } else {
          markUnavailable("WebView.available() unavailable");
        }
      } catch {
        markUnavailable("WebView.available() threw");
      }
    });

    const handleLinkPress = (event: TextViewLinkPressEvent): void => {
      const url = normalizeUrl(event?.url);
      if (url.length === 0) return;
      if (isDocumentAnchor(url)) return;
      if (isAllowedLinkUrl(url)) {
        if (typeof onOpenUrl === "function") {
          try {
            onOpenUrl(url);
          } catch {
            // Host callback errors never break rendering.
          }
        }
        return;
      }
      report(
        createDiagnostic(W_URL_BLOCKED, "Blocked link URL in Html", {
          ...keyField,
          attr: "url",
          detail: { url: shortenUrl(url) },
        }),
      );
    };

    const webviewProps = computed(() =>
      buildWebviewProps({
        html: sanitized(),
        allowedOrigins,
        onError: handleWebviewError,
      }),
    );

    const htmlView = (): JSX.Element => (
      <TextView
        class="text-foreground"
        html={sanitized()}
        links="report"
        onLinkPress={handleLinkPress}
      />
    );

    const body = (): JSX.Element => {
      if (isEmpty()) return createPlaceholder();
      const info = modeInfo();
      if (info.mode === "webview" && allowWebview) {
        const status = webviewStatus();
        if (status === "available") {
          const built = webviewProps();
          return (
            <View class="w-full overflow-hidden rounded-(--radius) border border-border">
              <WebView
                html={built.html}
                javaScriptEnabled={built.javaScriptEnabled}
                incognito={built.incognito}
                allowNavigation={built.allowNavigation}
                onLoad={() => {
                  initialPageLoaded = true;
                }}
                onError={built.onError}
              />
            </View>
          );
        }
        if (status === "unavailable") {
          return (
            <View class="w-full gap-1">
              <Text class="text-xs text-muted-foreground">
                WebView unavailable — showing sanitized HTML
              </Text>
              {htmlView()}
            </View>
          );
        }
        // Checking availability: render the safe sanitized fallback meanwhile.
      }
      return htmlView();
    };

    return (
      <View testID={testID} class="w-full">
        {body()}
      </View>
    );
  };
}

/** Default host opt-in implementation: `allowWebview: false`. */
export const htmlEscapeComponent: HostComponentImpl = createHtmlComponent({
  allowWebview: false,
});

/** Alias for `htmlEscapeComponent`. */
export const htmlComponent: HostComponentImpl = htmlEscapeComponent;

/** Recommended registration map: carries the spec allowlist. */
export const htmlEscapeComponents: ComponentsInput = {
  Html: { spec: htmlEscapeSpec, impl: htmlEscapeComponent },
};

/** Build a full `{ spec, impl }` registration for host opt-in variants. */
export function createHtmlRegistration(
  options: HtmlComponentOptions = {},
): HtmlComponentRegistration {
  return { spec: htmlEscapeSpec, impl: createHtmlComponent(options) };
}

/** Build a `components` map with host options applied to `Html`. */
export function createHtmlComponents(
  options: HtmlComponentOptions = {},
): ComponentsInput {
  return { Html: createHtmlRegistration(options) };
}
