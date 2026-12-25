/**
 * IU-043 packaged-app self-check probe (macOS, restricted capabilities).
 *
 * This is NOT a *.test.tsx file, so default `nsh test` ignores it. It is
 * packaged with the restricted manifest (`lab/nsh.restricted.json`) and the
 * standalone `.app` binary is launched directly by `scripts/macos-verify.sh`.
 *
 * The probe renders a visible PASS/FAIL report, logs one machine-readable
 * line (`IUI_PROBE_RESULT <json>`) through `console.log`, and also posts the
 * same JSON to the loopback gateway's honeypot endpoint (`/honey/package-probe`)
 * as a second capture channel for the verification script.
 */

import { mount, signal, Text, View } from "nsh";
import { checkAnswer, IntelligentAnswer } from "nsh-intelligent-ui";

const SAMPLE_ANSWER =
  'Hello from the packaged probe.\n\n<Stat label="N" value={2 + 2} />';

/**
 * Loopback gateway candidates, our dedicated verification gateway port first
 * (scripts/macos-verify.sh runs it on 8797), then the lab's default 8788 and
 * one spare port so a collision on another agent's gateway never fails the run.
 */
const GATEWAY_CANDIDATES = [8797, 8788, 8798] as const;

const NON_ALLOWLISTED_URL =
  "https://api.open-meteo.com/v1/forecast?latitude=47.6&longitude=-122.3&current=temperature_2m";

interface ProbeCheck {
  name: string;
  pass: boolean;
  detail: string;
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
  library: {
    checkValid: boolean;
    nodes: number;
    plans: number;
    diagnostics: number;
    answerDiagnostics: number;
    statsValid: boolean;
    error: string;
  };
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

async function runProbe(answerDiagnostics: number): Promise<ProbeResult> {
  const globals = globalThis as unknown as Record<string, unknown>;
  const details: ProbeDetails = {
    evalType: typeof globals.eval,
    functionBlockedError: "",
    library: {
      checkValid: false,
      nodes: 0,
      plans: 0,
      diagnostics: 0,
      answerDiagnostics,
      statsValid: false,
      error: "",
    },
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

  // 2. Hardened VM blocks the Function constructor (and does not execute code).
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
        typeof built === "function" ? "constructor returned a function" : "constructor returned";
      hardeningFunctionBlocked = false;
    }
  } catch (error) {
    hardeningFunctionBlocked = true;
    const described = describeError(error);
    details.functionBlockedError = `${described.name}: ${described.message}`;
  }

  // 3. The library bundles, validates the sample answer and renders it without
  //    diagnostics (the sample is mounted above and reports via onDiagnostic).
  let libraryLoadsAndWorks = false;
  try {
    const checked = checkAnswer(SAMPLE_ANSWER);
    details.library = {
      checkValid: checked.diagnostics.length === 0,
      nodes: checked.stats.nodes,
      plans: checked.stats.plans,
      diagnostics: checked.diagnostics.length,
      answerDiagnostics,
      statsValid: checked.stats.valid,
      error: "",
    };
    libraryLoadsAndWorks =
      checked.stats.valid &&
      checked.diagnostics.length === 0 &&
      checked.stats.plans >= 1 &&
      answerDiagnostics === 0;
  } catch (error) {
    details.library.answerDiagnostics = answerDiagnostics;
    details.library.checkValid = false;
    details.library.error = describeError(error).message;
  }

  // 4. Loopback gateway is reachable: /health identifies it and /models
  //    returns ok JSON with a data array.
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

  // 5. A host outside the restricted allowlist must be refused by the network
  //    capability sandbox (ERR_ACCESS_DENIED).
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
      detail: `checkAnswer valid=${details.library.statsValid} nodes=${details.library.nodes} plans=${details.library.plans} diagnostics=${details.library.diagnostics} answerDiagnostics=${details.library.answerDiagnostics}`,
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
    loopbackGatewayReachable,
    nonAllowlistedNetworkBlocked,
    checks,
    details,
    completedAt: new Date().toISOString(),
  };
}

function ProbeView() {
  const status = signal("Running packaged self-checks…");
  const checks = signal<ProbeCheck[]>([]);
  const summary = signal("");
  const answerDiagnostics = signal(0);

  void (async () => {
    // Let the first frame paint (including the IntelligentAnswer sample).
    await new Promise<void>((resolve) => setTimeout(resolve, 300));
    let result: ProbeResult;
    try {
      result = await runProbe(answerDiagnostics());
    } catch (error) {
      const described = describeError(error);
      result = {
        hardeningEvalRemoved: false,
        hardeningFunctionBlocked: false,
        libraryLoadsAndWorks: false,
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
          library: {
            checkValid: false,
            nodes: 0,
            plans: 0,
            diagnostics: 0,
            answerDiagnostics: answerDiagnostics(),
            statsValid: false,
            error: "",
          },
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
    const allPassed =
      result.hardeningEvalRemoved &&
      result.hardeningFunctionBlocked &&
      result.libraryLoadsAndWorks &&
      result.loopbackGatewayReachable &&
      result.nonAllowlistedNetworkBlocked;
    summary.set(allPassed ? "ALL CHECKS PASSED" : "CHECKS FAILED");
    status.set(`Completed ${result.completedAt}`);
    console.log("IUI_PROBE_RESULT " + JSON.stringify(result));
    // Second capture channel: the gateway records every /honey request.
    if (result.details.gatewayPort !== null) {
      try {
        await fetch(
          `http://127.0.0.1:${result.details.gatewayPort}/honey/package-probe`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(result),
          },
        );
      } catch {
        // The console.log line is the primary channel; ignore this fallback.
      }
    }
  })();

  return (
    <View testID="probe-root" class="flex-1 gap-3 bg-background p-4">
      <Text class="text-lg font-semibold text-foreground">
        IU-043 Packaged Probe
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
        Library render check (expect N 4):
      </Text>
      <View class="w-full rounded-(--radius) border border-border bg-card p-3">
        <IntelligentAnswer
          source={SAMPLE_ANSWER}
          class="w-full"
          onDiagnostic={() => answerDiagnostics.update((n) => n + 1)}
        />
      </View>
    </View>
  );
}

mount(ProbeView);
