const VALID_SCOPES = new Set(["shared", "application"]);

export function defineModule(definition) {
  if (!definition?.id || !definition?.name) throw new Error("Module id and name are required");
  if (!VALID_SCOPES.has(definition.scope)) throw new Error(`Invalid module scope: ${definition.scope}`);
  return Object.freeze({
    version: 1,
    owner: definition.scope === "shared" ? "platform" : definition.appId,
    extensionPolicy: definition.scope === "shared" ? "adapter" : "private",
    ...definition,
  });
}

export function defineAppManifest(manifest) {
  if (!manifest?.id || !manifest?.name) throw new Error("App manifest id and name are required");
  const modules = [...(manifest.modules || [])];
  return Object.freeze({ ...manifest, modules: Object.freeze(modules) });
}

export function createModuleVariant(base, overrides = {}) {
  return Object.freeze({
    ...base,
    ...overrides,
    capabilities: Object.freeze({ ...(base.capabilities || {}), ...(overrides.capabilities || {}) }),
    slots: Object.freeze({ ...(base.slots || {}), ...(overrides.slots || {}) }),
    tokens: Object.freeze({ ...(base.tokens || {}), ...(overrides.tokens || {}) }),
  });
}

export function moduleById(manifest, moduleId) {
  return manifest.modules.find((module) => module.id === moduleId) || null;
}
