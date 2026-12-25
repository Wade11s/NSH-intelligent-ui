/**
 * Component registry: built-ins, host implementation overrides, and
 * host-added components (SPEC §3.7).
 */

import {
  type ComponentImpl,
  type ComponentRegistration,
  type ComponentSpec,
  ComponentSpecError,
  defineComponentSpec,
  isPlainRecord,
  type PropValidationResult,
  validateComponentName,
  validateProps,
} from "./component-spec";
import {
  createDiagnostic,
  type Diagnostic,
  W_UNKNOWN_COMPONENT,
} from "./diagnostics";

export type BuiltinComponent = ComponentSpec | ComponentRegistration;
export type BuiltinInput =
  | readonly BuiltinComponent[]
  | Record<string, BuiltinComponent>
  | undefined;

/** An override replaces only the implementation; it keeps the existing spec. */
export type ComponentOverride =
  | ComponentImpl
  | { impl: ComponentImpl; spec?: ComponentSpec };

export type OverridesInput = Record<string, ComponentOverride> | undefined;

export interface RegistryEntry {
  spec: ComponentSpec;
  impl?: ComponentImpl;
}

function hasSpecField(value: unknown): value is ComponentRegistration {
  return isPlainRecord(value) && "spec" in value;
}

function isComponentSpecLike(value: unknown): value is ComponentSpec {
  return isPlainRecord(value) && typeof value.name === "string" && isPlainRecord(value.props);
}

function normalizeBuiltinEntry(
  value: unknown,
  expectedName?: string,
): ComponentRegistration {
  if (hasSpecField(value)) {
    const spec = value.spec;
    if (value.impl !== undefined && typeof value.impl !== "function") {
      throw new ComponentSpecError(["impl: must be a function"], spec?.name);
    }
    if (expectedName !== undefined && isComponentSpecLike(spec) && spec.name !== expectedName) {
      throw new ComponentSpecError(
        [`key "${expectedName}" does not match spec name "${spec.name}"`],
        expectedName,
      );
    }
    return { spec: spec as ComponentSpec, impl: value.impl as ComponentImpl | undefined };
  }
  if (isComponentSpecLike(value)) {
    if (expectedName !== undefined && value.name !== expectedName) {
      throw new ComponentSpecError(
        [`key "${expectedName}" does not match spec name "${value.name}"`],
        expectedName,
      );
    }
    return { spec: value };
  }
  throw new ComponentSpecError(["built-in entry must be a ComponentSpec or { spec, impl }"]);
}

export class ComponentRegistry {
  private entries = new Map<string, RegistryEntry>();

  /** Add a component with a full spec (and optional implementation). */
  registerComponent(registration: ComponentRegistration): this {
    if (!isPlainRecord(registration)) {
      throw new ComponentSpecError(["registration must be an object with { spec, impl }"]);
    }
    const spec = defineComponentSpec(registration.spec);
    if (this.entries.has(spec.name)) {
      throw new ComponentSpecError(
        [`component "${spec.name}" is already registered`],
        spec.name,
      );
    }
    if (registration.impl !== undefined && typeof registration.impl !== "function") {
      throw new ComponentSpecError(["impl: must be a function"], spec.name);
    }
    this.entries.set(spec.name, { spec, impl: registration.impl });
    return this;
  }

  /** Replace an existing component's implementation while keeping its spec. */
  overrideImplementation(name: string, impl: ComponentImpl): this {
    if (typeof impl !== "function") {
      throw new ComponentSpecError(["impl: must be a function"], name);
    }
    const entry = this.entries.get(name);
    if (!entry) {
      throw new ComponentSpecError(
        [`cannot override implementation of unknown component "${name}"`],
        name,
      );
    }
    entry.impl = impl;
    return this;
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  getSpec(name: string): ComponentSpec | undefined {
    const entry = this.entries.get(name);
    return entry ? entry.spec : undefined;
  }

  getImpl(name: string): ComponentImpl | undefined {
    const entry = this.entries.get(name);
    return entry ? entry.impl : undefined;
  }

  getEntry(name: string): RegistryEntry | undefined {
    return this.entries.get(name);
  }

  names(): string[] {
    const result: string[] = [];
    for (const name of this.entries.keys()) result.push(name);
    return result;
  }

  listSpecs(): ComponentSpec[] {
    const result: ComponentSpec[] = [];
    for (const entry of this.entries.values()) result.push(entry.spec);
    return result;
  }

  listEntries(): RegistryEntry[] {
    const result: RegistryEntry[] = [];
    for (const entry of this.entries.values()) result.push(entry);
    return result;
  }

  get size(): number {
    return this.entries.size;
  }
}

/** Standalone helper: register one component into an existing registry. */
export function registerComponent(
  registry: ComponentRegistry,
  registration: ComponentRegistration,
): ComponentRegistry {
  registry.registerComponent(registration);
  return registry;
}

/**
 * Build an effective registry from built-in specs/registrations and host
 * overrides. Function overrides replace an implementation while keeping the
 * spec; `{ spec, impl }` entries add a new component (or throw on duplicate).
 */
export function createRegistry(
  builtin?: BuiltinInput,
  overrides?: OverridesInput,
): ComponentRegistry {
  const registry = new ComponentRegistry();

  if (Array.isArray(builtin)) {
    for (const item of builtin) {
      const normalized = normalizeBuiltinEntry(item);
      registry.registerComponent(normalized);
    }
  } else if (builtin !== undefined) {
    if (!isPlainRecord(builtin)) {
      throw new ComponentSpecError(["built-in registry must be an array or object"]);
    }
    for (const name of Object.keys(builtin)) {
      const normalized = normalizeBuiltinEntry(builtin[name], name);
      registry.registerComponent(normalized);
    }
  }

  if (overrides !== undefined) {
    if (!isPlainRecord(overrides)) {
      throw new ComponentSpecError(["overrides must be an object keyed by component name"]);
    }
    for (const name of Object.keys(overrides)) {
      const override = overrides[name];
      if (typeof override === "function") {
        registry.overrideImplementation(name, override);
        continue;
      }
      if (!isPlainRecord(override) || typeof override.impl !== "function") {
        throw new ComponentSpecError(
          [`override "${name}" must be an impl function or { impl, spec? }`],
          name,
        );
      }
      if (override.spec !== undefined) {
        if (registry.has(name)) {
          throw new ComponentSpecError(
            [`component "${name}" already exists; overrides may only replace its implementation`],
            name,
          );
        }
        if (!isComponentSpecLike(override.spec) || override.spec.name !== name) {
          throw new ComponentSpecError(
            [`override "${name}" spec.name must equal the override key`],
            name,
          );
        }
        registry.registerComponent({
          spec: override.spec,
          impl: override.impl,
        });
      } else {
        registry.overrideImplementation(name, override.impl);
      }
    }
  }

  return registry;
}

export interface ComponentValidationResult extends PropValidationResult {
  name: string;
  known: boolean;
  reserved: boolean;
  spec?: ComponentSpec;
  impl?: ComponentImpl;
}

/**
 * Validate a model-emitted component name and its props against a registry:
 * reserved names record `W_RESERVED_NAME`, unregistered names record
 * `W_UNKNOWN_COMPONENT`, and known components run `validateProps`.
 */
export function validateComponent(
  registry: ComponentRegistry,
  name: string,
  props?: Record<string, unknown> | null,
  options: { key?: string } = {},
): ComponentValidationResult {
  const reservedDiagnostic = validateComponentName(name);
  if (reservedDiagnostic !== undefined) {
    return {
      name,
      known: false,
      reserved: true,
      props: Object.create(null),
      diagnostics: [reservedDiagnostic],
      missingRequired: [],
      unknownProps: [],
      droppedProps: [],
    };
  }

  const entry = registry.getEntry(name);
  if (!entry) {
    const diagnostic: Diagnostic = createDiagnostic(
      W_UNKNOWN_COMPONENT,
      `Unknown component "${name}"`,
      { key: options.key, attr: "name", detail: { name } },
    );
    return {
      name,
      known: false,
      reserved: false,
      props: Object.create(null),
      diagnostics: [diagnostic],
      missingRequired: [],
      unknownProps: [],
      droppedProps: [],
    };
  }

  const validated = validateProps(entry.spec, props, options);
  return {
    ...validated,
    name,
    known: true,
    reserved: false,
    spec: entry.spec,
    impl: entry.impl,
  };
}
