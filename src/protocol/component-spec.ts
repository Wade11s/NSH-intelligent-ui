/**
 * ComponentSpec / PropSpec contracts and validation/default helpers
 * (SPEC §3.7, §3.8).
 */

import {
  createDiagnostic,
  type Diagnostic,
  W_PROP_REQUIRED,
  W_PROP_TYPE,
  W_RESERVED_NAME,
  W_UNKNOWN_PROP,
} from "./diagnostics";

export type PropType = "string" | "number" | "boolean" | "json" | "enum" | "action";

export interface PropSpec {
  type: PropType;
  required?: boolean;
  enum?: string[];
  default?: unknown;
  description?: string;
}

export interface EventSpec {
  args?: Record<string, PropSpec>;
}

export type ChildrenMode = "none" | "blocks" | "inline";
export type ComponentPosition = "block" | "inline";

export interface ComponentSpec<P = Record<string, unknown>> {
  /** PascalCase component name; built-in or host-added. */
  name: string;
  /** One-line description for prompts and diagnostics. */
  summary: string;
  /** Allowlist of props; unlisted props are dropped with `W_UNKNOWN_PROP`. */
  props: Record<string, PropSpec>;
  /** Allowlisted event prop names and optional argument specs. */
  events?: Record<string, EventSpec>;
  /** `none` = self-closing leaf; `blocks`/`inline` = container. */
  children?: ChildrenMode;
  /** Default `block`. */
  position?: ComponentPosition;
  /** Supports `bind` / `initial` shorthand. */
  binding?: boolean;
  /** Supports `source` / `args` / `data`. */
  source?: boolean;
  /** Few-shot snippets for prompting. */
  examples?: string[];
  /** High-risk; not advertised to the model by default. */
  restricted?: boolean;
}

/**
 * Component implementation placeholder contract for the protocol layer.
 * The UI layer narrows the return type to `JSX.Element` when it wraps NSH views.
 */
export type ComponentImpl<P = Record<string, unknown>> = (props: P) => unknown;

export interface ComponentRegistration<P = Record<string, unknown>> {
  spec: ComponentSpec<P>;
  impl?: ComponentImpl<P>;
}

export const COMPONENT_NAME_PATTERN = /^[A-Z][A-Za-z0-9]*$/;
export const EVENT_NAME_PATTERN = /^on[A-Z][A-Za-z0-9]*$/;
export const PROP_NAME_PATTERN = /^[a-z][A-Za-z0-9]*$/;

const PROP_TYPES: readonly PropType[] = [
  "string",
  "number",
  "boolean",
  "json",
  "enum",
  "action",
];
const CHILDREN_MODES: readonly ChildrenMode[] = ["none", "blocks", "inline"];
const POSITIONS: readonly ComponentPosition[] = ["block", "inline"];
const FORBIDDEN_PROP_NAMES = new Set(["class", "style", "children"]);

export function isPascalCaseComponentName(name: unknown): name is string {
  return typeof name === "string" && COMPONENT_NAME_PATTERN.test(name);
}

/** The `IUI` prefix is reserved for internal runtime markers. */
export function isReservedComponentName(name: unknown): name is string {
  return typeof name === "string" && name.slice(0, 3) === "IUI";
}

export function isValidEventName(name: unknown): name is string {
  return typeof name === "string" && EVENT_NAME_PATTERN.test(name);
}

export function isValidPropName(name: unknown): name is string {
  return typeof name === "string" && PROP_NAME_PATTERN.test(name);
}

/**
 * Diagnostic for a model-emitted component name that is reserved
 * (`W_RESERVED_NAME`); regular unknown names are reported by the registry.
 */
export function validateComponentName(name: string): Diagnostic | undefined {
  if (isReservedComponentName(name)) {
    return createDiagnostic(
      W_RESERVED_NAME,
      `Component name "${name}" uses the reserved IUI prefix`,
      { attr: "name", detail: { name } },
    );
  }
  return undefined;
}

export class ComponentSpecError extends Error {
  readonly issues: string[];
  readonly componentName?: string;

  constructor(issues: string[], componentName?: string) {
    const label = componentName ? ` "${componentName}"` : "";
    super(`Invalid ComponentSpec${label}: ${issues.join("; ")}`);
    this.name = "ComponentSpecError";
    this.issues = issues;
    this.componentName = componentName;
  }
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function setOwn(record: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function isPropType(value: unknown): value is PropType {
  return typeof value === "string" && PROP_TYPES.indexOf(value as PropType) >= 0;
}

function validatePropSpec(propName: string, value: unknown, path: string): string[] {
  const issues: string[] = [];
  if (!isValidPropName(propName)) {
    issues.push(`${path}: invalid prop name "${propName}"`);
  } else if (FORBIDDEN_PROP_NAMES.has(propName)) {
    issues.push(`${path}: prop "${propName}" is forbidden in component specs`);
  }
  if (!isPlainRecord(value)) {
    issues.push(`${path}: must be an object`);
    return issues;
  }
  if (!isPropType(value.type)) {
    issues.push(`${path}.type: unknown prop type ${JSON.stringify(value.type)}`);
  }
  if (value.type === "enum") {
    const values = value.enum;
    if (!Array.isArray(values) || values.length === 0) {
      issues.push(`${path}.enum: enum props require a non-empty string array`);
    } else {
      for (let i = 0; i < values.length; i++) {
        if (typeof values[i] !== "string") {
          issues.push(`${path}.enum[${i}]: must be a string`);
        }
      }
    }
  } else if (value.enum !== undefined) {
    if (!Array.isArray(value.enum)) {
      issues.push(`${path}.enum: must be an array of strings`);
    } else {
      for (let i = 0; i < value.enum.length; i++) {
        if (typeof value.enum[i] !== "string") {
          issues.push(`${path}.enum[${i}]: must be a string`);
        }
      }
    }
  }
  if (value.required !== undefined && typeof value.required !== "boolean") {
    issues.push(`${path}.required: must be a boolean`);
  }
  if (value.description !== undefined && typeof value.description !== "string") {
    issues.push(`${path}.description: must be a string`);
  }
  if (value.default !== undefined && isPropType(value.type)) {
    const spec = value as unknown as PropSpec;
    if (!matchesPropType(spec, value.default)) {
      issues.push(`${path}.default: does not match prop type "${spec.type}"`);
    }
  }
  return issues;
}

/** Returns human-readable validation errors; empty means the spec is valid. */
export function validateComponentSpec(spec: unknown): string[] {
  const issues: string[] = [];
  if (!isPlainRecord(spec)) return ["ComponentSpec must be an object"];

  const name = spec.name;
  if (typeof name !== "string" || name.length === 0) {
    issues.push("name: must be a non-empty PascalCase string");
  } else if (isReservedComponentName(name)) {
    issues.push(`name: "${name}" uses the reserved IUI prefix`);
  } else if (!isPascalCaseComponentName(name)) {
    issues.push(`name: "${name}" is not PascalCase ([A-Z][A-Za-z0-9]*)`);
  }

  if (typeof spec.summary !== "string" || spec.summary.length === 0) {
    issues.push("summary: must be a non-empty string");
  }

  if (!isPlainRecord(spec.props)) {
    issues.push("props: must be an object");
  } else {
    for (const propName of Object.keys(spec.props)) {
      issues.push(
        ...validatePropSpec(propName, spec.props[propName], `props.${propName}`),
      );
    }
  }

  if (spec.events !== undefined) {
    if (!isPlainRecord(spec.events)) {
      issues.push("events: must be an object");
    } else {
      for (const eventName of Object.keys(spec.events)) {
        if (!isValidEventName(eventName)) {
          issues.push(
            `events.${eventName}: malformed event name (expected on + PascalCase, e.g. onPress)`,
          );
        }
        const eventSpec = spec.events[eventName];
        if (!isPlainRecord(eventSpec)) {
          issues.push(`events.${eventName}: must be an object`);
          continue;
        }
        if (eventSpec.args !== undefined) {
          if (!isPlainRecord(eventSpec.args)) {
            issues.push(`events.${eventName}.args: must be an object`);
          } else {
            for (const argName of Object.keys(eventSpec.args)) {
              issues.push(
                ...validatePropSpec(
                  argName,
                  eventSpec.args[argName],
                  `events.${eventName}.args.${argName}`,
                ),
              );
            }
          }
        }
      }
    }
  }

  if (
    spec.children !== undefined &&
    (typeof spec.children !== "string" ||
      CHILDREN_MODES.indexOf(spec.children as ChildrenMode) < 0)
  ) {
    issues.push(`children: must be one of ${CHILDREN_MODES.join(", ")}`);
  }
  if (
    spec.position !== undefined &&
    (typeof spec.position !== "string" ||
      POSITIONS.indexOf(spec.position as ComponentPosition) < 0)
  ) {
    issues.push(`position: must be one of ${POSITIONS.join(", ")}`);
  }
  for (const flag of ["binding", "source", "restricted"] as const) {
    if (spec[flag] !== undefined && typeof spec[flag] !== "boolean") {
      issues.push(`${flag}: must be a boolean`);
    }
  }
  if (spec.examples !== undefined) {
    if (!Array.isArray(spec.examples)) {
      issues.push("examples: must be an array of strings");
    } else {
      for (let i = 0; i < spec.examples.length; i++) {
        if (typeof spec.examples[i] !== "string") {
          issues.push(`examples[${i}]: must be a string`);
        }
      }
    }
  }
  return issues;
}

/** Validate a spec and return it; throws `ComponentSpecError` when invalid. */
export function defineComponentSpec<P = Record<string, unknown>>(
  spec: ComponentSpec<P>,
): ComponentSpec<P> {
  const issues = validateComponentSpec(spec);
  if (issues.length > 0) {
    const name =
      isPlainRecord(spec) && typeof spec.name === "string" ? spec.name : undefined;
    throw new ComponentSpecError(issues, name);
  }
  return spec;
}

/** Recursively checks JSON-compatible values (no functions, symbols or cycles). */
export function isJsonValue(value: unknown, depth = 0, seen?: Set<unknown>): boolean {
  if (value === null) return true;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return true;
  if (kind === "number") return Number.isFinite(value as number);
  if (kind !== "object") return false;
  if (depth >= 64) return false;
  const visited = seen ?? new Set<unknown>();
  if (visited.has(value)) return false;
  visited.add(value);
  let ok = true;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!isJsonValue(value[i], depth + 1, visited)) {
        ok = false;
        break;
      }
    }
  } else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      visited.delete(value);
      return false;
    }
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!isJsonValue(record[key], depth + 1, visited)) {
        ok = false;
        break;
      }
    }
  }
  visited.delete(value);
  return ok;
}

/** Type check for a literal/evaluated value against a `PropSpec`. */
export function matchesPropType(prop: PropSpec, value: unknown): boolean {
  switch (prop.type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "json":
      return isJsonValue(value);
    case "enum":
      return (
        typeof value === "string" &&
        Array.isArray(prop.enum) &&
        prop.enum.indexOf(value) >= 0
      );
    case "action":
      // Action expressions are compiled by the action layer; presence is enough here.
      return value !== undefined && value !== null;
    default:
      return false;
  }
}

/** The declared default for one prop, or `undefined`. */
export function getPropDefault(prop: PropSpec): unknown {
  return prop.default;
}

/** All declared defaults for a component, keyed by prop name. */
export function getComponentDefaults(spec: ComponentSpec): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const name of Object.keys(spec.props)) {
    const prop = spec.props[name];
    if (prop.default !== undefined) setOwn(defaults, name, prop.default);
  }
  return defaults;
}

export interface PropValidationOptions {
  /** Node key used in diagnostics. */
  key?: string;
}

export interface PropValidationResult {
  /** Effective prop values: valid supplied values plus declared defaults. */
  props: Record<string, unknown>;
  diagnostics: Diagnostic[];
  missingRequired: string[];
  unknownProps: string[];
  droppedProps: string[];
}

/**
 * Validate supplied props against a component spec. Unknown props are dropped
 * (`W_UNKNOWN_PROP`), wrong types fall back to defaults (`W_PROP_TYPE`), and
 * missing required props are reported (`W_PROP_REQUIRED`).
 */
export function validateProps(
  spec: ComponentSpec,
  input: Record<string, unknown> | undefined | null,
  options: PropValidationOptions = {},
): PropValidationResult {
  const key = options.key;
  // Null-prototype map: reading an unlisted prop (e.g. "constructor" or
  // "toString") must yield undefined, never an inherited Object.prototype key.
  const values: Record<string, unknown> = Object.create(null);
  const diagnostics: Diagnostic[] = [];
  const missingRequired: string[] = [];
  const unknownProps: string[] = [];
  const droppedProps: string[] = [];

  for (const name of Object.keys(spec.props)) {
    const prop = spec.props[name];
    if (prop.default !== undefined) setOwn(values, name, prop.default);
  }

  const supplied = input ?? {};
  for (const name of Object.keys(supplied)) {
    const value = supplied[name];
    // Only own spec entries count: inherited Object.prototype keys such as
    // "constructor" or "toString" must not be treated as known props/events.
    const prop = hasOwn(spec.props, name) ? spec.props[name] : undefined;
    const eventSpec =
      spec.events !== undefined && hasOwn(spec.events, name)
        ? spec.events[name]
        : undefined;
    if (prop === undefined && eventSpec === undefined) {
      unknownProps.push(name);
      diagnostics.push(
        createDiagnostic(
          W_UNKNOWN_PROP,
          `Unknown prop "${name}" on component "${spec.name}"`,
          { key, attr: name, detail: { component: spec.name } },
        ),
      );
      continue;
    }
    if (prop === undefined) {
      // Event prop (allowed by `events`; action parsing happens later).
      if (value !== undefined) setOwn(values, name, value);
      continue;
    }
    if (value === undefined) continue;
    if (!matchesPropType(prop, value)) {
      droppedProps.push(name);
      diagnostics.push(
        createDiagnostic(
          W_PROP_TYPE,
          `Prop "${name}" on component "${spec.name}" expects ${prop.type}`,
          {
            key,
            attr: name,
            detail: { component: spec.name, expected: prop.type },
          },
        ),
      );
      continue;
    }
    setOwn(values, name, value);
  }

  for (const name of Object.keys(spec.props)) {
    const prop = spec.props[name];
    if (prop.required && values[name] === undefined) {
      missingRequired.push(name);
      diagnostics.push(
        createDiagnostic(
          W_PROP_REQUIRED,
          `Missing required prop "${name}" on component "${spec.name}"`,
          { key, attr: name, detail: { component: spec.name } },
        ),
      );
    }
  }

  return {
    props: values,
    diagnostics,
    missingRequired,
    unknownProps,
    droppedProps,
  };
}
