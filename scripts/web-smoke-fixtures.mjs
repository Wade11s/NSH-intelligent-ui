/**
 * Shared constants for the IU-042 web smoke suite (packaged CSP + Ego Lite).
 * Pure JS, zero dependencies.
 */

export const APP_NAME = "Intelligent UI Lab";
export const PROTOCOL_LABEL = "Protocol iui/1";
export const GATEWAY_PORT = 8798;
export const DEFAULT_GATEWAY_PORT = 8788;
export const DEV_PORT = 8811;

export const DESKTOP_VIEWPORT = Object.freeze({ width: 1280, height: 860 });
export const PHONE_VIEWPORT = Object.freeze({ width: 390, height: 844 });

export const SCREENSHOTS = Object.freeze({
  desktopLight: "web-desktop-light.png",
  desktopDark: "web-desktop-dark.png",
  phoneLight: "web-phone-light.png",
  phoneDark: "web-phone-dark.png",
  canvasLogic: "web-canvas-logic.png",
  focus: "web-focus.png",
  budgetDebug: "web-budget-debug.png",
  devServer: "web-dev-server.png",
});

export const SCENARIO = Object.freeze({
  weather: "Two-city weather comparison",
  bagel: "Bagel recipe scaling",
  pace: "Last eight 5K paces",
  diff: "What changed in this draft?",
  quiz: "Quiz choice form",
  chitChat: "Plain chit-chat",
  sunset: "Sunset simulator primitives",
  budget: "Failure: logic budget rollback",
});

export const EXPECTED = Object.freeze({
  composerPrompt: "Hello from the composer smoke test",
  composerAnswer: "Hello! I'm happy to help",
  reasoningMarker: "No comparison, form, diagram or data visualization is needed",
  paceAnswer: "Your last eight 5K runs are trending faster",
  diffAnswer: "Here is what changed between the two drafts",
  bagelFlourInitial: "Flour needed: 180 g",
  bagelWaterInitial: "Water: 108 g",
  sunsetInitial: "Sunset at 40%",
  sunsetAdvanced: "Sunset at 55%",
  budgetRollback: "No state write committed yet.",
  budgetEscaped: "State write escaped (unexpected)",
  budgetDiagnostic: "E_LOGIC_BUDGET",
});

export const EVIL_HOST = "evil-csp-block.example.com";
