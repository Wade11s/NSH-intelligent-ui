/**
 * Showcase player host — one NSH Web bundle hosting every demo.
 *
 * Initial options come from `<script id="nsh-params">` (written by the site
 * build's player-options post-pass from `?demo`, `?idiom`, `?theme`, `?palette`)
 * with `hostEvent` fallbacks. While running, the parent docs page switches demo,
 * example snippet, appearance and palette via `postMessage` -> `player.hostEvent`
 * without reloading this iframe. Palette/appearance changes do NOT remount the
 * active demo so user state and streams survive.
 */

import { host, setColorScheme, setTheme, signal, Scroll, Text, View, type Component } from "nsh";
import { PAGE_MAP } from "../shared/catalog";
import { paletteById } from "../shared/palettes";
import { ChromeBadge } from "./chrome";
import { ALL_DEMO_IDS, demoCatalog } from "./catalog";
import { makeExampleSnippetDemo } from "./demos-scenarios";

function applyPalette(id: unknown): void {
  if (typeof id !== "string") return;
  try {
    setTheme(paletteById(id).theme);
  } catch {
    // Unknown palette values never break the running demo.
  }
}

function applyTheme(value: unknown): void {
  if (value !== "light" && value !== "dark") return;
  try {
    setColorScheme(value);
  } catch {
    // Ignore appearance failures in restricted hosts.
  }
}

function App() {
  const params = (host.params ?? {}) as Record<string, unknown>;
  const initialDemo = typeof params.demo === "string" ? params.demo : "";
  const initialExample =
    typeof params.example === "number" && Number.isFinite(params.example)
      ? Math.floor(params.example)
      : -1;

  applyPalette(params.palette);
  applyTheme(params.theme);

  const currentDemo = signal(initialDemo);
  const currentExample = signal(initialExample);
  const version = signal(0);

  host.on<{ demo?: unknown; example?: unknown }>("iui-nav", (data) => {
    const nextDemo = typeof data?.demo === "string" ? data.demo : currentDemo();
    const nextExample =
      typeof data?.example === "number" && Number.isFinite(data.example)
        ? Math.floor(data.example)
        : -1;
    currentDemo.set(nextDemo);
    currentExample.set(nextExample);
    version.set(version() + 1);
  });

  host.on<string>("iui-palette", (paletteId) => {
    applyPalette(paletteId);
  });

  host.on<string>("iui-theme", (theme) => {
    applyTheme(theme);
  });

  const screenFor = (): Component => {
    const id = currentDemo();
    const exIndex = currentExample();
    if (exIndex >= 0) {
      const entry = PAGE_MAP.get(id);
      const example = entry?.examples[exIndex];
      if (example) return makeExampleSnippetDemo(example.title, example.code);
    }
    const known = demoCatalog[id];
    if (known) return known;
    return IndexScreen;
  };

  const items = () => [{ key: `${version()}:${currentDemo()}:${currentExample()}` }];

  return (
    <View class="flex-1 bg-background">
      <Each of={items()} key={(item: { key: string }) => item.key}>
        {() => {
          const Screen = screenFor();
          return <Screen />;
        }}
      </Each>
    </View>
  );
}

function IndexScreen(): ReturnType<Component> {
  return (
    <View class="flex-1 bg-background p-4">
      <Text class="text-lg font-semibold text-foreground">NSH Intelligent UI Player</Text>
      <Text class="text-xs text-muted-foreground">Choose a demo from the component documentation.</Text>
      <Scroll class="flex-1 mt-3">
        <View class="w-full gap-2">
          <View class="flex-row flex-wrap gap-2">
            <Each of={ALL_DEMO_IDS} key={(id: string) => id}>
              {(id: () => string) => <ChromeBadge label={id()} />}
            </Each>
          </View>
          <ChromeBadge label={`${ALL_DEMO_IDS.length} demos ready`} primary />
        </View>
      </Scroll>
    </View>
  );
}

export { App };

// Mount through NSH's root entry. Kept in a separate statement so `runDemo`-style
// callers could import `App` if embedded without mounting twice.
import { mount } from "nsh";
mount(App);
