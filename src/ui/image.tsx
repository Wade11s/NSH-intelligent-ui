/**
 * Built-in `Image` data display component (SPEC §5.3).
 *
 * Wraps NSH `Image` with URL allowlist validation (host helper), alt text,
 * aspect ratio and fit, source data `{ src }` / `{ url }` (+ optional `alt`),
 * loading skeleton and stable error/blocked/empty placeholders.
 */

import {
  computed,
  effect,
  Image as NshImage,
  signal,
  Text,
  View,
  type JSX,
} from "nsh";
import { createDiagnostic, W_URL_BLOCKED } from "../protocol/diagnostics";
import { shortenUrl } from "../answer/url";

interface ImageProps {
  alt?: unknown;
  src?: unknown;
  aspect?: unknown;
  fit?: unknown;
  data?: unknown;
  imageUrlAllowed?: unknown;
  reportDiagnostic?: unknown;
  id?: unknown;
  state?: unknown;
  key?: unknown;
}

type SourceStatus =
  | { kind: "loading" }
  | { kind: "dataError"; message: string }
  | { kind: "src"; src: string };

type Validation =
  | { kind: "loading" }
  | { kind: "dataError" }
  | { kind: "empty" }
  | { kind: "blocked" }
  | { kind: "ready"; src: string };

function readData(props: ImageProps): unknown {
  if (typeof props.data !== "function") return undefined;
  try {
    return (props.data as () => unknown)();
  } catch {
    return undefined;
  }
}

function errorMessage(value: unknown): string | undefined {
  if (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).error === "string"
  ) {
    return (value as Record<string, unknown>).error as string;
  }
  return undefined;
}

export function ImageImpl(props: ImageProps): JSX.Element {
  const testID = (): string | undefined =>
    typeof props.id === "string" && props.id.length > 0 ? props.id : undefined;

  const aspect = (): number => {
    const raw = props.aspect;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return Math.min(10, Math.max(0.1, raw));
    }
    return 16 / 9;
  };

  const fit = (): "cover" | "contain" =>
    props.fit === "contain" ? "contain" : "cover";

  const alt = (): string => {
    const direct = props.alt;
    if (typeof direct === "string" && direct.trim().length > 0) return direct;
    const data = readData(props);
    if (
      data !== null &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      errorMessage(data) === undefined
    ) {
      const record = data as Record<string, unknown>;
      if (typeof record.alt === "string" && record.alt.trim().length > 0) {
        return record.alt;
      }
    }
    return "Image";
  };

  const sourceStatus = computed<SourceStatus>(() => {
    const direct =
      typeof props.src === "string" ? props.src.trim() : undefined;
    if (direct !== undefined && direct.length > 0) {
      return { kind: "src", src: direct };
    }
    const data = readData(props);
    if (data === undefined) {
      if (direct !== undefined) return { kind: "src", src: "" };
      return { kind: "loading" };
    }
    const error = errorMessage(data);
    if (error !== undefined) return { kind: "dataError", message: error };
    if (typeof data === "string") {
      return { kind: "src", src: data.trim() };
    }
    if (data !== null && typeof data === "object" && !Array.isArray(data)) {
      const record = data as Record<string, unknown>;
      const rawSrc =
        typeof record.src === "string"
          ? record.src
          : typeof record.url === "string"
            ? record.url
            : undefined;
      if (rawSrc !== undefined) return { kind: "src", src: rawSrc.trim() };
      return { kind: "src", src: "" };
    }
    return { kind: "src", src: "" };
  });

  const validation = signal<Validation>({ kind: "loading" });
  effect(() => {
    const status = sourceStatus();
    if (status.kind === "loading") {
      validation.set({ kind: "loading" });
      return;
    }
    if (status.kind === "dataError") {
      validation.set({ kind: "dataError" });
      return;
    }
    if (status.src.length === 0) {
      validation.set({ kind: "empty" });
      return;
    }
    const checker = props.imageUrlAllowed;
    const allowed =
      typeof checker === "function"
        ? Boolean((checker as (url: string) => boolean)(status.src))
        : false;
    if (allowed) {
      validation.set({ kind: "ready", src: status.src });
      return;
    }
    validation.set({ kind: "blocked" });
    const report = props.reportDiagnostic;
    if (typeof report === "function") {
      try {
        const key =
          typeof props.id === "string" && props.id.length > 0
            ? props.id
            : undefined;
        (report as (diagnostic: unknown) => void)(
          createDiagnostic(W_URL_BLOCKED, "Blocked image URL", {
            ...(key !== undefined ? { key } : {}),
            attr: "src",
            detail: { url: shortenUrl(status.src) },
          }),
        );
      } catch {
        // Diagnostic callbacks must never break rendering.
      }
    }
  });

  const loaded = signal(false);
  const loadFailed = signal(false);
  effect(() => {
    // Reset per-source load state whenever the resolved source changes.
    sourceStatus();
    loaded.set(false);
    loadFailed.set(false);
  });

  const loadingPlaceholder = (): JSX.Element => (
    <View
      class="w-full items-center justify-center gap-2 rounded-(--radius) border border-border bg-muted p-4"
      style={{ aspectRatio: aspect() }}
      accessibilityLabel={`Loading image: ${alt()}`}
    >
      <View class="h-3 w-24 rounded-sm bg-muted-foreground/20 animate-pulse motion-reduce:animate-none" />
      <Text class="text-xs text-muted-foreground">Loading image…</Text>
    </View>
  );

  const errorPlaceholder = (): JSX.Element => (
    <View
      class="w-full items-center justify-center rounded-(--radius) border border-border bg-muted p-4"
      style={{ aspectRatio: aspect() }}
    >
      <Text class="text-center text-sm text-muted-foreground">
        {`Image unavailable: ${alt()}`}
      </Text>
    </View>
  );

  const body = (): JSX.Element => {
    const state = validation();
    if (state.kind === "loading") return loadingPlaceholder();
    if (
      state.kind === "dataError" ||
      state.kind === "empty" ||
      state.kind === "blocked"
    ) {
      return errorPlaceholder();
    }
    if (loadFailed()) return errorPlaceholder();
    return (
      <View
        class={`w-full overflow-hidden rounded-(--radius) border border-border bg-muted ${
          loaded() ? "" : "animate-pulse motion-reduce:animate-none"
        }`}
        style={{ aspectRatio: aspect() }}
      >
        <NshImage
          src={state.src}
          accessibilityLabel={alt()}
          style={{
            width: "100%",
            height: "100%",
            objectFit: fit(),
          }}
          onLoad={() => {
            loaded.set(true);
            loadFailed.set(false);
          }}
          onError={() => {
            loadFailed.set(true);
            loaded.set(false);
          }}
        />
      </View>
    );
  };

  return (
    <View testID={testID()} class="w-full">
      {body()}
    </View>
  );
}
