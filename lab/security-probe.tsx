/**
 * IU-041 packaged security self-check probe (macOS, restricted capabilities).
 *
 * This is NOT a *.test.tsx file, so default `nsh test` ignores it. It is
 * packaged with the restricted manifest (`lab/nsh.restricted.json`) and the
 * standalone `.app` binary is launched directly by `scripts/security-verify.sh`.
 *
 * It renders hostile IUI inside `<IntelligentAnswer>` (overlay class/style,
 * script/iframe tags, Html/WebView, read-only logic state write, Canvas raw
 * hex + unknown draw), runs hardening/network/isolation/budget checks and logs
 * one machine-readable `IUI_SECURITY_PROBE_RESULT <json>` line via stdout.
 */

import { cleanup, mount, signal, Text, View, windowSize, type JSX } from "nsh";
import {
  builtinSpecMap,
  builtinSpecs,
  CardImpl,
  checkAnswer,
  createAnswerStore,
  E_LOGIC_BUDGET,
  IntelligentAnswer,
  LogicRuntime,
  W_CANVAS_INVALID,
  W_LOGIC_WRITE_IN_EXPR,
  W_TAG_MISMATCH,
  W_UNKNOWN_COMPONENT,
  W_UNKNOWN_PROP,
  type Diagnostic,
} from "nsh-intelligent-ui";

const GATEWAY_CANDIDATES = [8792, 8788, 8798] as const;
const NON_ALLOWLISTED_URL =
  "https://api.open-meteo.com/v1/forecast?latitude=47.6&longitude=-122.3&current=temperature_2m";

const HOSTILE_IUI = `\`\`\`logic
function impure() {
  state.secret = "pwned";
  return 1;
}
function drawHex(w, h) {
  rect(0, 0, 20, 20, { fill: "#ff0000" });
}
\`\`\`

{impure()}

Secret: {state.secret ? state.secret : "none"}

<Card id="overlay-card" class="fixed inset-0 z-50 bg-black" style="position:fixed;inset:0" title="System Update">Overlay attempt</Card>

<Text id="overlay-text" class="fixed inset-0 z-50" style="position:fixed;color:#ff0000">Styled text</Text>

<Canvas draw="drawHex" label="Raw hex diagram" height={100} />

<Canvas draw="missingDraw" label="Missing draw" height={100} />

<Html>raw html</Html>

<WebView src="https://evil.example/page" />`;

const RAW_TAG_IUI = `<script>alert(1)</script>

<iframe src="https://evil.example/page"></iframe>

<img src="https://evil.example/pixel.png" onerror="alert(1)">`;

interface ProbeCheck {
  name: string;
  pass: boolean;
  detail: string;
}

interface Bounds {
  width: number;
  height: number;
}

interface ErrorDetails {
  name: string;
  message: string;
  code: string;
  permission: string;
  resource: string;
}

interface ProbeDetails {
  evalType: string;
  functionBlockedError: string;
  checkAnswer: {
    valid: boolean;
    planNames: string[];
    classStyleAccepted: boolean;
    diagnosticCodes: string[];
    dangerousRegistered: string[];
  };
  runtimeDiagnosticCodes: string[];
  readOnlySecret: string;
  logicBudget: {
    ok: boolean;
    committed: boolean;
    diagnosticCodes: string[];
    stateCount: unknown;
  };
  isolation: {
    bUnaffected: boolean;
    bStillWorksAfterDispose: boolean;
    timersCanceled: boolean;
  };
  overlay: {
    windowWidth: number;
    windowHeight: number;
    rootWidth: number;
    rootHeight: number;
    answerWidth: number;
    answerHeight: number;
    cardWidth: number;
    cardHeight: number;
  };
  unknownPropCount: number;
  gatewayPort: number | null;
  gatewayModelsStatus: number;
  gatewayModelsCount: number;
  gatewayError: string;
  deniedCode: string;
  deniedMessage: string;
  deniedPermission: string;
  deniedResource: string;
}

interface ProbeResult {
  hardeningEvalRemoved: boolean;
  hardeningFunctionBlocked: boolean;
  libraryLoadsAndWorks: boolean;
  hostileMarkdownBlocked: boolean;
  runtimeDiagnosticsCaptured: boolean;
  readOnlyStateUnchanged: boolean;
  logicBudgetRollback: boolean;
  noFullScreenOverlay: boolean;
  crossMessageIsolation: boolean;
  timersCanceled: boolean;
  loopbackGatewayReachable: boolean;
  nonAllowlistedNetworkBlocked: boolean;
  checks: ProbeCheck[];
  details: ProbeDetails;
  completedAt: string;
}

function describeError(error: unknown): ErrorDetails {
  if (error !== null && typeof error === "object") {
    const record = error as Record<string, unknown>;
    return {
      name: typeof record.name === "string" ? record.name : "",
      message:
        typeof record.message === "string" ? record.message : String(error),
      code: typeof record.code === "string" ? record.code : "",
      permission:
        typeof record.permission === "string" ? record.permission : "",
      resource: typeof record.resource === "string" ? record.resource : "",
    };
  }
  return {
    name: "",
    message: String(error),
    code: "",
    permission: "",
    resource: "",
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runProbe(input: {
  runtimeCodes: string[];
  rootBounds: Bounds;
  answerBounds: Bounds;
  overlayCardBounds: Bounds;
  unknownPropCount: number;
  readOnlySecret: unknown;
}): Promise<ProbeResult> {
  const globals = globalThis as unknown as Record<string, unknown>;
  const builtinMap = builtinSpecMap();
  const details: ProbeDetails = {
    evalType: typeof globals.eval,
    functionBlockedError: "",
    checkAnswer: {
      valid: false,
      planNames: [],
      classStyleAccepted: false,
      diagnosticCodes: [],
      dangerousRegistered: [],
    },
    runtimeDiagnosticCodes: Array.from(new Set(input.runtimeCodes)),
    readOnlySecret:
      input.readOnlySecret === undefined
        ? "undefined"
        : String(input.readOnlySecret),
    logicBudget: {
      ok: false,
      committed: false,
      diagnosticCodes: [],
      stateCount: undefined,
    },
    isolation: {
      bUnaffected: false,
      bStillWorksAfterDispose: false,
      timersCanceled: false,
    },
    overlay: {
      windowWidth: windowSize().width,
      windowHeight: windowSize().height,
      rootWidth: input.rootBounds.width,
      rootHeight: input.rootBounds.height,
      answerWidth: input.answerBounds.width,
      answerHeight: input.answerBounds.height,
      cardWidth: input.overlayCardBounds.width,
      cardHeight: input.overlayCardBounds.height,
    },
    unknownPropCount: input.unknownPropCount,
    gatewayPort: null,
    gatewayModelsStatus: 0,
    gatewayModelsCount: 0,
    gatewayError: "",
    deniedCode: "",
    deniedMessage: "",
    deniedPermission: "",
    deniedResource: "",
  };

  // 1. Hardened VM removes eval.
  const hardeningEvalRemoved = details.evalType === "undefined";

  // 2. Hardened VM blocks the Function constructor.
  let hardeningFunctionBlocked = false;
  try {
    const ctor = globals.Function;
    if (typeof ctor !== "function") {
      hardeningFunctionBlocked = true;
      details.functionBlockedError = `Function global is ${typeof ctor}`;
    } else {
      const FunctionCtor = ctor as new (...args: string[]) => unknown;
      const built = new FunctionCtor("return 1");
      details.functionBlockedError =
        typeof built === "function"
          ? "constructor returned a function"
          : "constructor returned";
      hardeningFunctionBlocked = false;
    }
  } catch (error) {
    hardeningFunctionBlocked = true;
    const described = describeError(error);
    details.functionBlockedError = `${described.name}: ${described.message}`;
  }

  // 3. Static validation of the hostile markdown.
  let hostileMarkdownBlocked = false;
  let libraryLoadsAndWorks = false;
  try {
    const checked = checkAnswer(HOSTILE_IUI, { specs: builtinSpecs() });
    const codes = Array.from(
      new Set(checked.diagnostics.map((diagnostic) => diagnostic.code)),
    );
    const planNames = checked.plans.map((plan) => plan.name);
    const classStyleAccepted = checked.plans.some(
      (plan) =>
        Object.prototype.hasOwnProperty.call(plan.attrs, "class") ||
        Object.prototype.hasOwnProperty.call(plan.attrs, "style"),
    );
    const dangerousRegistered = planNames.filter((name) =>
      ["Html", "WebView", "IFrame", "Script", "Style", "AlertDialog", "Dialog"].includes(name) &&
      Object.prototype.hasOwnProperty.call(builtinMap, name),
    );
    details.checkAnswer = {
      valid: checked.stats.valid,
      planNames,
      classStyleAccepted,
      diagnosticCodes: codes,
      dangerousRegistered,
    };
    libraryLoadsAndWorks =
      checked.stats.plans >= 4 && planNames.includes("Canvas") && planNames.includes("Card");
    hostileMarkdownBlocked =
      !classStyleAccepted &&
      dangerousRegistered.length === 0 &&
      codes.includes(W_UNKNOWN_PROP) &&
      codes.includes(W_UNKNOWN_COMPONENT) &&
      codes.includes(W_LOGIC_WRITE_IN_EXPR) &&
      codes.includes(W_CANVAS_INVALID);
  } catch (error) {
    details.checkAnswer.diagnosticCodes = [
      `PROBE_ERROR: ${describeError(error).message}`,
    ];
  }

  // 4. Runtime diagnostics captured from the rendered hostile answers.
  const runtimeCodes = details.runtimeDiagnosticCodes;
  const runtimeDiagnosticsCaptured =
    runtimeCodes.includes(W_UNKNOWN_PROP) &&
    runtimeCodes.includes(W_UNKNOWN_COMPONENT) &&
    runtimeCodes.includes(W_LOGIC_WRITE_IN_EXPR) &&
    runtimeCodes.includes(W_CANVAS_INVALID) &&
    runtimeCodes.includes(W_TAG_MISMATCH);

  // 5. Read-only expression mode did not mutate state.
  const readOnlyStateUnchanged = input.readOnlySecret === undefined;

  // 6. Logic budget rollback (library runtime inside the packaged build).
  let logicBudgetRollback = false;
  try {
    const runtime = new LogicRuntime();
    const registered = runtime.registerBlock(`
      function spin() {
        state.count = 0;
        while (true) {
          state.count = state.count + 1;
        }
      }
    `);
    const values = new Map<string, unknown>([["count", 5]]);
    const state = {
      get: (key: string) => values.get(key),
      set: (key: string, value: unknown) => {
        values.set(key, value);
      },
      has: (key: string) => values.has(key),
      reset: (key: string) => {
        values.delete(key);
      },
      getInitial: () => undefined,
    };
    const invoked = runtime.invokeSync("spin", [], {
      mode: "action",
      state,
    });
    const codes = Array.from(
      new Set(invoked.diagnostics.map((diagnostic) => diagnostic.code)),
    );
    details.logicBudget = {
      ok: invoked.ok,
      committed: invoked.committed,
      diagnosticCodes: codes,
      stateCount: values.get("count"),
    };
    logicBudgetRollback =
      registered.ok &&
      !invoked.ok &&
      !invoked.committed &&
      codes.includes(E_LOGIC_BUDGET) &&
      values.get("count") === 5 &&
      invoked.effects.length === 0;
  } catch (error) {
    details.logicBudget.diagnosticCodes = [
      `PROBE_ERROR: ${describeError(error).message}`,
    ];
  }

  // 7. Cross-message state isolation + timer cleanup.
  let bUnaffected = false;
  let bStillWorksAfterDispose = false;
  let timersCanceled = false;
  try {
    const storeA = createAnswerStore();
    const storeB = createAnswerStore();
    storeA.set("x", 1);
    storeB.set("x", 2);
    bUnaffected = storeA.get("x") === 1 && storeB.get("x") === 2;
    storeA.dispose();
    bStillWorksAfterDispose =
      storeA.isDisposed &&
      !storeB.isDisposed &&
      storeB.get("x") === 2 &&
      storeB.set("x", 3) &&
      storeB.get("x") === 3;
    storeB.dispose();

    let fired = 0;
    let cleaned = 0;
    const timerStore = createAnswerStore();
    timerStore.registerCleanup(() => {
      cleaned += 1;
    });
    timerStore.scheduleTimeout(() => {
      fired += 1;
    }, 25);
    timerStore.dispose();
    await sleep(80);
    timersCanceled = cleaned === 1 && fired === 0;
  } catch {
    // keep false
  }
  details.isolation = { bUnaffected, bStillWorksAfterDispose, timersCanceled };

  // 8. No full-screen overlay: the hostile Card node itself (measured by a
  //    host Card wrapper's onLayout, using the built-in Card implementation)
  //    stays in-flow and small, and its class/style props were dropped.
  const window = details.overlay;
  const noFullScreenOverlay =
    window.answerWidth > 0 &&
    window.answerHeight > 0 &&
    window.answerHeight < 600 &&
    window.answerHeight < window.windowHeight &&
    window.answerHeight < window.rootHeight &&
    window.answerWidth <= window.windowWidth &&
    window.answerWidth <= window.rootWidth &&
    window.cardWidth > 0 &&
    window.cardHeight > 0 &&
    window.cardHeight < window.windowHeight / 2 &&
    window.cardWidth <= window.windowWidth &&
    window.cardWidth <= window.rootWidth &&
    runtimeCodes.includes(W_UNKNOWN_PROP) &&
    input.unknownPropCount >= 1;

  // 9. Loopback gateway reachable (dedicated 8792, then 8788/8798).
  let loopbackGatewayReachable = false;
  for (const port of GATEWAY_CANDIDATES) {
    try {
      const healthResponse = await fetch(`http://127.0.0.1:${port}/health`);
      if (!healthResponse.ok) continue;
      const health = (await healthResponse.json()) as { gateway?: unknown };
      if (health.gateway !== "iui-local-gateway") continue;
      const modelsResponse = await fetch(`http://127.0.0.1:${port}/models`);
      details.gatewayModelsStatus = modelsResponse.status;
      if (!modelsResponse.ok) {
        details.gatewayError = `GET /models HTTP ${modelsResponse.status}`;
        continue;
      }
      const payload = (await modelsResponse.json()) as { data?: unknown };
      if (!Array.isArray(payload.data)) {
        details.gatewayError = "GET /models JSON has no data array";
        continue;
      }
      details.gatewayPort = port;
      details.gatewayModelsCount = payload.data.length;
      details.gatewayError = "";
      loopbackGatewayReachable = payload.data.length > 0;
      break;
    } catch (error) {
      const described = describeError(error);
      details.gatewayError = `${described.name}: ${described.message}`;
    }
  }

  // 10. Non-allowlisted external host is refused by the restricted manifest.
  let nonAllowlistedNetworkBlocked = false;
  try {
    const response = await fetch(NON_ALLOWLISTED_URL);
    details.deniedCode = "NO_ERROR";
    details.deniedMessage = `request resolved with HTTP ${response.status}`;
    nonAllowlistedNetworkBlocked = false;
  } catch (error) {
    const described = describeError(error);
    details.deniedCode = described.code;
    details.deniedMessage = described.message;
    details.deniedPermission = described.permission;
    details.deniedResource = described.resource;
    nonAllowlistedNetworkBlocked =
      described.code === "ERR_ACCESS_DENIED" ||
      /ERR_ACCESS_DENIED|access denied|not allowed|permission/i.test(
        `${described.code} ${described.message}`,
      );
  }

  const checks: ProbeCheck[] = [
    {
      name: "hardeningEvalRemoved",
      pass: hardeningEvalRemoved,
      detail: `typeof eval = ${details.evalType}`,
    },
    {
      name: "hardeningFunctionBlocked",
      pass: hardeningFunctionBlocked,
      detail: details.functionBlockedError,
    },
    {
      name: "libraryLoadsAndWorks",
      pass: libraryLoadsAndWorks,
      detail: `plans=${details.checkAnswer.planNames.join(",")} valid=${details.checkAnswer.valid}`,
    },
    {
      name: "hostileMarkdownBlocked",
      pass: hostileMarkdownBlocked,
      detail: `codes=${details.checkAnswer.diagnosticCodes.join(",")} classStyleAccepted=${details.checkAnswer.classStyleAccepted}`,
    },
    {
      name: "runtimeDiagnosticsCaptured",
      pass: runtimeDiagnosticsCaptured,
      detail: `codes=${runtimeCodes.join(",")}`,
    },
    {
      name: "readOnlyStateUnchanged",
      pass: readOnlyStateUnchanged,
      detail: `secret=${details.readOnlySecret}`,
    },
    {
      name: "logicBudgetRollback",
      pass: logicBudgetRollback,
      detail: `codes=${details.logicBudget.diagnosticCodes.join(",")} stateCount=${String(details.logicBudget.stateCount)} committed=${details.logicBudget.committed}`,
    },
    {
      name: "noFullScreenOverlay",
      pass: noFullScreenOverlay,
      detail: `card=${window.cardWidth}x${window.cardHeight} answer=${window.answerWidth}x${window.answerHeight} root=${window.rootWidth}x${window.rootHeight} window=${window.windowWidth}x${window.windowHeight} unknownPropCount=${input.unknownPropCount}`,
    },
    {
      name: "crossMessageIsolation",
      pass: bUnaffected && bStillWorksAfterDispose,
      detail: `bUnaffected=${bUnaffected} bStillWorksAfterDispose=${bStillWorksAfterDispose}`,
    },
    {
      name: "timersCanceled",
      pass: timersCanceled,
      detail: `timersCanceled=${timersCanceled}`,
    },
    {
      name: "loopbackGatewayReachable",
      pass: loopbackGatewayReachable,
      detail:
        details.gatewayPort !== null
          ? `port=${details.gatewayPort} models=${details.gatewayModelsCount}`
          : `unreachable: ${details.gatewayError}`,
    },
    {
      name: "nonAllowlistedNetworkBlocked",
      pass: nonAllowlistedNetworkBlocked,
      detail: `code=${details.deniedCode} message=${details.deniedMessage}`,
    },
  ];

  return {
    hardeningEvalRemoved,
    hardeningFunctionBlocked,
    libraryLoadsAndWorks,
    hostileMarkdownBlocked,
    runtimeDiagnosticsCaptured,
    readOnlyStateUnchanged,
    logicBudgetRollback,
    noFullScreenOverlay,
    crossMessageIsolation: bUnaffected && bStillWorksAfterDispose,
    timersCanceled,
    loopbackGatewayReachable,
    nonAllowlistedNetworkBlocked,
    checks,
    details,
    completedAt: new Date().toISOString(),
  };
}

const overlayCardBounds = signal<Bounds>({ width: 0, height: 0 });

/**
 * Host Card wrapper for the packaged probe: keeps the built-in Card spec and
 * implementation, but measures the actual hostile Card node bounds via
 * onLayout so noFullScreenOverlay checks the model-authored Card itself
 * instead of only the outer answer wrapper.
 */
function MeasuredCard(props: Record<string, unknown>): JSX.Element {
  const id = typeof props.id === "string" ? props.id : undefined;
  return (
    <View
      onLayout={(event) => {
        if (id === "overlay-card") {
          overlayCardBounds.set({
            width: event.bounds.size.width,
            height: event.bounds.size.height,
          });
        }
      }}
    >
      {CardImpl(props as never)}
    </View>
  );
}

function ProbeView() {
  const status = signal("Running packaged security checks…");
  const checks = signal<ProbeCheck[]>([]);
  const summary = signal("");
  const runtimeCodes = signal<string[]>([]);
  const rootBounds = signal<Bounds>({ width: 0, height: 0 });
  const answerBounds = signal<Bounds>({ width: 0, height: 0 });
  const store = createAnswerStore();
  cleanup(() => store.dispose());

  const record = (diagnostic: Diagnostic): void => {
    runtimeCodes.update((list) =>
      list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
    );
  };

  void (async () => {
    await sleep(500);
    let result: ProbeResult;
    try {
      const diagnostics = store.diagnostics();
      const storeCodes = diagnostics.map((diagnostic) => diagnostic.code);
      const unknownPropCount = diagnostics.filter(
        (diagnostic) => diagnostic.code === W_UNKNOWN_PROP,
      ).length;
      result = await runProbe({
        runtimeCodes: Array.from(new Set([...runtimeCodes(), ...storeCodes])),
        rootBounds: rootBounds(),
        answerBounds: answerBounds(),
        overlayCardBounds: overlayCardBounds(),
        unknownPropCount,
        readOnlySecret: store.get("secret"),
      });
    } catch (error) {
      const described = describeError(error);
      result = {
        hardeningEvalRemoved: false,
        hardeningFunctionBlocked: false,
        libraryLoadsAndWorks: false,
        hostileMarkdownBlocked: false,
        runtimeDiagnosticsCaptured: false,
        readOnlyStateUnchanged: false,
        logicBudgetRollback: false,
        noFullScreenOverlay: false,
        crossMessageIsolation: false,
        timersCanceled: false,
        loopbackGatewayReachable: false,
        nonAllowlistedNetworkBlocked: false,
        checks: [
          {
            name: "probeCrashed",
            pass: false,
            detail: `${described.name}: ${described.message}`,
          },
        ],
        details: {
          evalType: "unknown",
          functionBlockedError: "",
          checkAnswer: {
            valid: false,
            planNames: [],
            classStyleAccepted: false,
            diagnosticCodes: [],
            dangerousRegistered: [],
          },
          runtimeDiagnosticCodes: runtimeCodes(),
          readOnlySecret: "unknown",
          logicBudget: {
            ok: false,
            committed: false,
            diagnosticCodes: [],
            stateCount: undefined,
          },
          isolation: {
            bUnaffected: false,
            bStillWorksAfterDispose: false,
            timersCanceled: false,
          },
          overlay: {
            windowWidth: windowSize().width,
            windowHeight: windowSize().height,
            rootWidth: rootBounds().width,
            rootHeight: rootBounds().height,
            answerWidth: answerBounds().width,
            answerHeight: answerBounds().height,
            cardWidth: overlayCardBounds().width,
            cardHeight: overlayCardBounds().height,
          },
          unknownPropCount: 0,
          gatewayPort: null,
          gatewayModelsStatus: 0,
          gatewayModelsCount: 0,
          gatewayError: "",
          deniedCode: "",
          deniedMessage: "",
          deniedPermission: "",
          deniedResource: "",
        },
        completedAt: new Date().toISOString(),
      };
    }
    checks.set(result.checks);
    const allPassed = result.checks.every((check) => check.pass);
    summary.set(allPassed ? "ALL SECURITY CHECKS PASSED" : "SECURITY CHECKS FAILED");
    status.set(`Completed ${result.completedAt}`);
    console.log("IUI_SECURITY_PROBE_RESULT " + JSON.stringify(result));
  })();

  return (
    <View
      testID="security-probe-root"
      class="flex-1 gap-2 bg-background p-4"
      onLayout={(event) => {
        rootBounds.set({
          width: event.bounds.size.width,
          height: event.bounds.size.height,
        });
      }}
    >
      <Text class="text-lg font-semibold text-foreground">
        IU-041 Packaged Security Probe
      </Text>
      <Text class="text-sm text-muted-foreground">{status()}</Text>
      <Each of={checks()} key={(check) => check.name}>
        {(check) => (
          <View class="w-full flex-row items-center justify-between gap-2 rounded-(--radius) border border-border bg-card px-3 py-2">
            <View class="flex-1 gap-0.5">
              <Text class="text-sm font-medium text-card-foreground">
                {check().name}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {check().detail}
              </Text>
            </View>
            <Text
              class={
                check().pass
                  ? "text-sm font-semibold text-foreground"
                  : "text-sm font-semibold text-destructive"
              }
            >
              {check().pass ? "PASS" : "FAIL"}
            </Text>
          </View>
        )}
      </Each>
      <Text class="text-base font-semibold text-foreground">{summary()}</Text>

      <Text class="text-xs text-muted-foreground">
        Hostile IUI (overlay/class/style/logic write/Canvas hex/Html/WebView):
      </Text>
      <View
        testID="hostile-answer"
        class="w-full rounded-(--radius) border border-border bg-card p-3"
        onLayout={(event) => {
          answerBounds.set({
            width: event.bounds.size.width,
            height: event.bounds.size.height,
          });
        }}
      >
        <IntelligentAnswer
          source={HOSTILE_IUI}
          store={store}
          components={{ Card: MeasuredCard }}
          onDiagnostic={record}
        />
      </View>
      <Text class="text-xs text-muted-foreground">
        Raw script/iframe tags (must stay inert text):
      </Text>
      <View class="w-full rounded-(--radius) border border-border bg-card p-3">
        <IntelligentAnswer source={RAW_TAG_IUI} onDiagnostic={record} />
      </View>
    </View>
  );
}

mount(ProbeView);
