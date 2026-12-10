import type { NodeKindStyle, PresetDefinition } from './types.ts';

export const RAILS_WOODS_PRESET: PresetDefinition = {
  id: 'rails-woods',
  label: 'Rails / Woods',
  defaultKind: 'domain',
  kinds: {
    environment: { id: 'environment', label: 'Environment', glyph: 'domain', accentToken: '--c-link' },
    domain: { id: 'domain', label: 'Domain', glyph: 'domain', accentToken: '--c-select' },
    package: { id: 'package', label: 'Package', glyph: 'domain', accentToken: '--c-select' },
    engine: { id: 'engine', label: 'Engine', glyph: 'domain', accentToken: '--c-link' },
    controller: { id: 'controller', label: 'Controller', glyph: 'controller', accentToken: '--c-link' },
    route: { id: 'route', label: 'Route', glyph: 'controller', accentToken: '--c-link' },
    graphql: { id: 'graphql', label: 'GraphQL', glyph: 'controller', accentToken: '--c-select' },
    middleware: { id: 'middleware', label: 'Middleware', glyph: 'controller', accentToken: '--c-mut' },
    action_cable_channel: { id: 'action_cable_channel', label: 'Channel', glyph: 'controller', accentToken: '--c-link' },
    service: { id: 'service', label: 'Service', glyph: 'service', accentToken: '--c-select' },
    manager: { id: 'manager', label: 'Manager', glyph: 'service', accentToken: '--c-select' },
    policy: { id: 'policy', label: 'Policy', glyph: 'service', accentToken: '--c-mod' },
    pundit_policy: { id: 'pundit_policy', label: 'Policy', glyph: 'service', accentToken: '--c-mod' },
    serializer: { id: 'serializer', label: 'Serializer', glyph: 'service', accentToken: '--c-link' },
    decorator: { id: 'decorator', label: 'Decorator', glyph: 'service', accentToken: '--c-link' },
    validator: { id: 'validator', label: 'Validator', glyph: 'service', accentToken: '--c-mod' },
    concern: { id: 'concern', label: 'Concern', glyph: 'service', accentToken: '--c-select' },
    poro: { id: 'poro', label: 'PORO', glyph: 'service', accentToken: '--c-select' },
    component: { id: 'component', label: 'Component', glyph: 'service', accentToken: '--c-link' },
    view_component: { id: 'view_component', label: 'ViewComponent', glyph: 'service', accentToken: '--c-link' },
    view_template: { id: 'view_template', label: 'Template', glyph: 'service', accentToken: '--c-mut' },
    model: { id: 'model', label: 'Model', glyph: 'model', accentToken: '--c-fresh' },
    table: { id: 'table', label: 'Table', glyph: 'model', accentToken: '--c-fresh' },
    database_table: { id: 'database_table', label: 'Table', glyph: 'model', accentToken: '--c-fresh' },
    database_view: { id: 'database_view', label: 'DB View', glyph: 'model', accentToken: '--c-fresh' },
    migration: { id: 'migration', label: 'Migration', glyph: 'model', accentToken: '--c-mut' },
    job: { id: 'job', label: 'Job', glyph: 'job', accentToken: '--c-hot' },
    scheduled_job: { id: 'scheduled_job', label: 'Scheduled Job', glyph: 'job', accentToken: '--c-hot' },
    rake_task: { id: 'rake_task', label: 'Rake Task', glyph: 'job', accentToken: '--c-hot' },
    mailer: { id: 'mailer', label: 'Mailer', glyph: 'job', accentToken: '--c-mod' },
    event: { id: 'event', label: 'Event', glyph: 'queue', accentToken: '--c-mod' },
    queue: { id: 'queue', label: 'Queue', glyph: 'queue', accentToken: '--c-mod' },
    ruby_class: { id: 'ruby_class', label: 'Class', glyph: 'service', accentToken: '--c-select' },
    ruby_module: { id: 'ruby_module', label: 'Module', glyph: 'domain', accentToken: '--c-link' },
    ruby_method: { id: 'ruby_method', label: 'Method', glyph: 'controller', accentToken: '--c-fresh' },
    ruby_file: { id: 'ruby_file', label: 'File', glyph: 'model', accentToken: '--c-mut' },
    external: { id: 'external', label: 'External', glyph: 'external', accentToken: '--c-mut', dashed: true },
    external_consumer: { id: 'external_consumer', label: 'External', glyph: 'external', accentToken: '--c-mut', dashed: true },
    factory: { id: 'factory', label: 'Factory', glyph: 'model', accentToken: '--c-mut', dashed: true },
    configuration: { id: 'configuration', label: 'Config', glyph: 'domain', accentToken: '--c-mut' },
    caching: { id: 'caching', label: 'Cache', glyph: 'queue', accentToken: '--c-mut' },
    doc: { id: 'doc', label: 'Doc', glyph: 'domain', accentToken: '--c-mut', dashed: true },
    proposed: { id: 'proposed', label: 'Proposed', glyph: 'proposed', accentToken: '--c-fresh', dashed: true },
    tail: { id: 'tail', label: 'Folded', glyph: 'tail', accentToken: '--c-rule2', dashed: true }
  }
};

export const C4_PRESET: PresetDefinition = {
  id: 'c4',
  label: 'C4 Architecture',
  defaultKind: 'component',
  kinds: {
    person: { id: 'person', label: 'Person', glyph: 'person', accentToken: '--c-link' },
    client: { id: 'client', label: 'Client', glyph: 'controller', accentToken: '--c-link' },
    gateway: { id: 'gateway', label: 'Gateway', glyph: 'controller', accentToken: '--c-link' },
    api: { id: 'api', label: 'API', glyph: 'controller', accentToken: '--c-link' },
    domain: { id: 'domain', label: 'Module Group', glyph: 'domain', accentToken: '--c-select' },
    system: { id: 'system', label: 'System', glyph: 'domain', accentToken: '--c-select' },
    config: { id: 'config', label: 'Config', glyph: 'domain', accentToken: '--c-mut' },
    container: { id: 'container', label: 'Container', glyph: 'service', accentToken: '--c-link' },
    component: { id: 'component', label: 'Component', glyph: 'service', accentToken: '--c-select' },
    service: { id: 'service', label: 'Service', glyph: 'service', accentToken: '--c-select' },
    worker: { id: 'worker', label: 'Worker', glyph: 'job', accentToken: '--c-hot' },
    cron: { id: 'cron', label: 'Cron', glyph: 'job', accentToken: '--c-hot' },
    datastore: { id: 'datastore', label: 'Datastore', glyph: 'model', accentToken: '--c-fresh' },
    database: { id: 'database', label: 'Database', glyph: 'model', accentToken: '--c-fresh' },
    storage: { id: 'storage', label: 'Storage', glyph: 'model', accentToken: '--c-fresh' },
    cache: { id: 'cache', label: 'Cache', glyph: 'queue', accentToken: '--c-mut' },
    queue: { id: 'queue', label: 'Queue', glyph: 'queue', accentToken: '--c-mod' },
    topic: { id: 'topic', label: 'Topic', glyph: 'queue', accentToken: '--c-mod' },
    event: { id: 'event', label: 'Event', glyph: 'queue', accentToken: '--c-mod' },
    external: { id: 'external', label: 'External', glyph: 'external', accentToken: '--c-mut', dashed: true },
    proposed: { id: 'proposed', label: 'Proposed', glyph: 'proposed', accentToken: '--c-fresh', dashed: true },
    tail: { id: 'tail', label: 'Folded', glyph: 'tail', accentToken: '--c-rule2', dashed: true }
  }
};

const presetRegistry = new Map<string, PresetDefinition>([
  [RAILS_WOODS_PRESET.id, RAILS_WOODS_PRESET],
  [C4_PRESET.id, C4_PRESET]
]);

const customKinds = new Map<string, NodeKindStyle>();

export function registerPreset(preset: PresetDefinition): void {
  presetRegistry.set(preset.id, preset);
}

export function registerNodeKind(kind: NodeKindStyle): void {
  customKinds.set(kind.id, kind);
}

export function hasPreset(id: string): boolean {
  return presetRegistry.has(id);
}

export function isKnownNodeKind(presetId: string, kindId: string): boolean {
  if (customKinds.has(kindId)) return true;
  const preset = presetRegistry.get(presetId);
  return Boolean(preset && Object.hasOwn(preset.kinds, kindId));
}

export function getPreset(id: string): PresetDefinition {
  return presetRegistry.get(id) ?? RAILS_WOODS_PRESET;
}

export function resolveKindStyle(presetId: string, kindId: string): NodeKindStyle {
  const custom = customKinds.get(kindId);
  if (custom) return custom;
  const preset = getPreset(presetId);
  if (Object.hasOwn(preset.kinds, kindId)) {
    return preset.kinds[kindId]!;
  }
  return preset.kinds[preset.defaultKind] ?? RAILS_WOODS_PRESET.kinds.domain!;
}
