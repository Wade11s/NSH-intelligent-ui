import { mount, Text, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";
import { DEMO_ANSWER } from "./demo-answer";
import { StockQuoteImpl, stockQuoteSpec } from "./host-components";
import { hostDemoThemeAdapter } from "./theme-adapter";
import { quoteTools } from "./host-tools";

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <Text class="text-sm text-muted-foreground">
        Host demo · custom theme · StockQuote · quote.lookup tool
      </Text>
      <IntelligentAnswer
        source={DEMO_ANSWER}
        components={{
          StockQuote: { spec: stockQuoteSpec, impl: StockQuoteImpl },
        }}
        themeAdapter={hostDemoThemeAdapter}
        tools={quoteTools}
        allowInlineExpressions={true}
        allowLogic={true}
      />
    </View>
  );
}

mount(App);
