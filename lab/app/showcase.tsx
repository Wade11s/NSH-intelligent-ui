/**
 * Lab Showcase screen: a polished gallery of the built-in component library,
 * rendered through the real `IntelligentAnswer` pipeline.
 */

import { Scroll, Text, View, type JSX } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";
import { LAB_COMPONENTS } from "./domain-components";
import { LAB_ALLOWED_IMAGE_HOSTS } from "./image-hosts";
import { SHOWCASE_SOURCE } from "./showcase-source";
import { LabBadge, LabButton } from "./ui";

export function ShowcaseScreen(props: {
  onOpenChat?: () => void;
}): JSX.Element {
  return (
    <Scroll class="flex-1">
      <View class="w-full gap-4 p-5">
        <View class="w-full gap-3 rounded-(--radius) border border-border bg-card p-5">
          <View class="w-full flex-row flex-wrap items-center gap-2">
            <LabBadge label="iui/1 showcase" tone="primary" />
            <LabBadge label="16 built-ins" />
            <LabBadge label="macOS + Web" />
          </View>
          <Text class="text-2xl font-semibold text-card-foreground">
            Generative UI, rendered natively
          </Text>
          <Text class="text-sm text-muted-foreground">
            A live tour of the component library: one declarative answer mixing
            Markdown, interactive controls, data display, and token-only
            primitives — rendered by IntelligentAnswer with no eval and no
            dynamic code.
          </Text>
          <View class="w-full flex-row flex-wrap items-center gap-2">
            <LabButton
              label="Open chat host"
              accessibilityLabel="Open chat host"
              tone="primary"
              size="sm"
              onPress={() => {
                if (typeof props.onOpenChat === "function") props.onOpenChat();
              }}
            />
            <Text class="text-xs text-muted-foreground">
              Interactive controls are live: drag, toggle, type and press them.
            </Text>
          </View>
        </View>

        <IntelligentAnswer
          source={SHOWCASE_SOURCE}
          components={LAB_COMPONENTS}
          allowedImageHosts={LAB_ALLOWED_IMAGE_HOSTS}
          class="w-full"
        />
      </View>
    </Scroll>
  );
}
