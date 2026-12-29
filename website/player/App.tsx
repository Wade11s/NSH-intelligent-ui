/**
 * Showcase player host — one NSH Web bundle hosting every demo, including the
 * chat playground (`demo=chat`) and in-chat mode (`chat=1`) for any page.
 *
 * Initial options come from `<script id="nsh-params">` (written by the site
 * build's player-options post-pass from `?demo`, `?idiom`, `?theme`, `?palette`)
 * with `hostEvent` fallbacks. While running, the parent docs page switches demo,
 * example snippet, chat mode, appearance and palette via `postMessage` ->
 * `player.hostEvent` without reloading this iframe.
 */

import { host, setColorScheme, setTheme, signal, mount, Scroll, Text, View, type Component } from "nsh";
import {
  PAGE_MAP,
  SCENARIO_SHORT_PROMPTS,
  SCENARIO_TRACE_BY_DEMO,
} from "../shared/catalog";
import { paletteById } from "../shared/palettes";
import { ChromeBadge } from "./chrome";
import { ALL_DEMO_IDS, demoCatalog } from "./catalog";
import { ChatHost, type ChatSeed } from "./chat-host";
import { heroSourceFor } from "./demos-builtins";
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

function ChatPlaygroundScreen(): ReturnType<Component> {
  return (
    <ChatHost
      initialSeeds={[
        {
          userText: SCENARIO_SHORT_PROMPTS["weather-compare"],
          seed: { traceKey: "weather-compare" },
        },
      ]}
      subtitle="Multi-turn playground · recorded traces + offline planner"
      listenForExternalPrompts
    />
  );
}

function PageChatScreen(props: { userText: string; seed: ChatSeed }): ReturnType<Component> {
  const seeds = [{ userText: props.userText, seed: props.seed }];
  return (
    <ChatHost
      initialSeeds={seeds}
      subtitle="In-chat view · earlier turns stay interactive"
      listenForExternalPrompts
    />
  );
}

function App() {
  const params = (host.params ?? {}) as Record<string, unknown>;
  const initialDemo = typeof params.demo === "string" ? params.demo : "";
  const initialExample =
    typeof params.example === "number" && Number.isFinite(params.example)
      ? Math.floor(params.example)
      : -1;
  const initialChat = params.chat === true;

  applyPalette(params.palette);
  applyTheme(params.theme);

  const currentDemo = signal(initialDemo);
  const currentExample = signal(initialExample);
  const currentChat = signal(initialChat);
  const version = signal(0);

  host.on<{ demo?: unknown; example?: unknown; chat?: unknown }>("iui-nav", (data) => {
    const nextDemo = typeof data?.demo === "string" ? data.demo : currentDemo();
    const nextExample =
      typeof data?.example === "number" && Number.isFinite(data.example)
        ? Math.floor(data.example)
        : -1;
    const nextChat = typeof data?.chat === "boolean" ? data.chat : currentChat();
    currentDemo.set(nextDemo);
    currentExample.set(nextExample);
    currentChat.set(nextChat);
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

    if (id === "chat") return ChatPlaygroundScreen;

    if (currentChat()) {
      const traceKey = SCENARIO_TRACE_BY_DEMO[id];
      let userText = `Show me a live ${PAGE_MAP.get(id)?.title ?? id} answer`;
      let seed: ChatSeed;
      if (traceKey !== undefined) {
        userText = SCENARIO_SHORT_PROMPTS[traceKey] ?? userText;
        seed = { traceKey };
      } else {
        const example = exIndex >= 0 ? PAGE_MAP.get(id)?.examples[exIndex] : undefined;
        if (example) {
          userText = `Show me this example: ${example.title}`;
          seed = { customSource: example.code };
        } else {
          seed = { customSource: heroSourceFor(id) };
        }
      }
      return () => <PageChatScreen userText={userText} seed={seed} />;
    }

    if (exIndex >= 0) {
      const entry = PAGE_MAP.get(id);
      const example = entry?.examples[exIndex];
      if (example) return makeExampleSnippetDemo(example.title, example.code);
    }
    const known = demoCatalog[id];
    if (known) return known;
    return IndexScreen;
  };

  const items = () => [{ key: `${version()}:${currentDemo()}:${currentExample()}:${currentChat()}` }];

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
mount(App);
