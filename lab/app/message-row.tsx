/**
 * Conversation List row components (SPEC §6, §7.1, §8.2).
 *
 * Rows read the List item accessor (`props.message()`) inside bindings only
 * and never create persistent local signals. Live assistant answers are keyed
 * by message id through `Each` so recycled cells always swap in the
 * session-owned AnswerStore for the row's current message id.
 */

import { computed, Text, View, type Accessor, type JSX } from "nsh";
import { IntelligentAnswer, type ActionTool } from "nsh-intelligent-ui";
import { LAB_COMPONENTS } from "./domain-components";
import { LAB_ALLOWED_IMAGE_HOSTS } from "./image-hosts";
import { ReasoningPanel } from "./panels";
import type { SessionManager } from "./session-manager";
import type { ChatMessage, LabMode } from "./types";
import { LabButton } from "./ui";

function UserRow(props: { message: () => ChatMessage }): JSX.Element {
  return (
    <View class="w-full flex-row justify-end">
      <View
        class="rounded-(--radius) bg-primary px-3.5 py-2.5 shadow-sm"
        style={{ maxWidth: "85%" }}
      >
        <Text class="text-sm text-primary-foreground">{props.message().text}</Text>
      </View>
    </View>
  );
}

function ColdRow(props: { message: () => ChatMessage }): JSX.Element {
  const statusLabel = computed(() => {
    const message = props.message();
    if (message.status === "aborted") return "Assistant · aborted · compacted";
    if (message.status === "error") return "Assistant · error · compacted";
    return "Assistant · compacted";
  });
  const bodyText = computed(() => {
    const message = props.message();
    return message.text.length > 0 ? message.text : "(empty answer)";
  });
  return (
    <View class="w-full gap-1 rounded-(--radius) border border-border bg-card p-3 shadow-sm">
      <Text class="text-xs font-medium text-muted-foreground">{statusLabel()}</Text>
      <Text class="text-sm text-card-foreground">{bodyText()}</Text>
    </View>
  );
}

function LiveAssistant(props: {
  id: string;
  manager: SessionManager;
  mode: Accessor<LabMode>;
  tools: Record<string, ActionTool>;
  expandedReasoning: Accessor<Record<string, boolean>>;
  onToggleReasoning: (id: string) => void;
  onInspect: (id: string) => void;
}): JSX.Element {
  const store = props.manager.getStore(props.id);
  if (store === undefined) {
    return <View class="w-full" />;
  }
  // Mode is fixed per message at creation time; switching the header mode
  // later does not change which tools/scheduler this answer used.
  const messageMode =
    props.manager.messageById(props.id)?.mode ?? props.mode();
  const statusLabel = computed(() => {
    if (store.streaming()) return "Streaming…";
    if (store.error() !== undefined) return "Error";
    const reason = store.finishReason();
    if (reason === "abort") return "Aborted";
    if (reason === "error") return "Error";
    if (reason === "length") return "Truncated";
    return "Done";
  });
  const expanded = (): boolean => props.expandedReasoning()[props.id] === true;
  return (
    <View class="w-full gap-2 rounded-(--radius) border border-border bg-card p-3 shadow-sm">
      <View class="w-full flex-row items-center justify-between gap-2">
        <Text class="text-sm font-medium text-card-foreground">Assistant</Text>
        <View class="flex-row items-center gap-1.5">
          <Text class="text-xs text-muted-foreground">{statusLabel()}</Text>
          <LabButton
            label="Inspect"
            accessibilityLabel="Inspect answer"
            tone="ghost"
            size="sm"
            onPress={() => props.onInspect(props.id)}
          />
        </View>
      </View>
      <ReasoningPanel
        expanded={expanded}
        reasoning={store.reasoning}
        onToggle={() => props.onToggleReasoning(props.id)}
      />
      <View testID={`answer-${props.id}`} class="w-full">
        <IntelligentAnswer
          source={store.text}
          streaming={store.streaming()}
          store={store}
          components={LAB_COMPONENTS}
          allowedImageHosts={LAB_ALLOWED_IMAGE_HOSTS}
          tools={messageMode === "direct" ? props.tools : undefined}
          serverManaged={messageMode === "gateway"}
        />
      </View>
      <If when={store.error() !== undefined}>
        <Text class="text-xs text-destructive">{store.error() ?? ""}</Text>
      </If>
    </View>
  );
}

function LiveRow(props: {
  message: () => ChatMessage;
  manager: SessionManager;
  mode: Accessor<LabMode>;
  tools: Record<string, ActionTool>;
  expandedReasoning: Accessor<Record<string, boolean>>;
  onToggleReasoning: (id: string) => void;
  onInspect: (id: string) => void;
}): JSX.Element {
  const ids = computed(() => [props.message().id]);
  return (
    <Each of={ids()} key={(id) => id}>
      {(id) => (
        <LiveAssistant
          id={id()}
          manager={props.manager}
          mode={props.mode}
          tools={props.tools}
          expandedReasoning={props.expandedReasoning}
          onToggleReasoning={props.onToggleReasoning}
          onInspect={props.onInspect}
        />
      )}
    </Each>
  );
}

export function ConversationRow(props: {
  message: () => ChatMessage;
  manager: SessionManager;
  mode: Accessor<LabMode>;
  tools: Record<string, ActionTool>;
  expandedReasoning: Accessor<Record<string, boolean>>;
  onToggleReasoning: (id: string) => void;
  onInspect: (id: string) => void;
}): JSX.Element {
  const kind = computed(() => {
    const message = props.message();
    if (message.role === "user") return "user";
    return message.compacted === true ? "cold" : "live";
  });
  return (
    <View class="w-full">
      {kind() === "user" ? (
        <UserRow message={props.message} />
      ) : kind() === "cold" ? (
        <ColdRow message={props.message} />
      ) : (
        <LiveRow
          message={props.message}
          manager={props.manager}
          mode={props.mode}
          tools={props.tools}
          expandedReasoning={props.expandedReasoning}
          onToggleReasoning={props.onToggleReasoning}
          onInspect={props.onInspect}
        />
      )}
    </View>
  );
}
