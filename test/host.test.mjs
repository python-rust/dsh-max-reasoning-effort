/**
 * Host-side tests for the subagent default-model boost.
 *
 * The plugin is exercised through a fake Cordis context and a fake subagent
 * runtime, so these tests assert the spec the runtime receives rather than
 * private helper names.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const plugin = await import('../lib/index.js');

/** Build one isolated runtime double and its services. */
function harness(options = {}) {
  const requests = [];
  const resolveCalls = [];
  const disposers = [];
  const services = new Map();
  class FakeSubagentRuntime {
    constructor(ctx) { this.ctx = ctx; }
    async startActivation(spec) {
      requests.push(spec);
      return { kind: 'activation', name: 'child' };
    }
  }
  const defaultRoute = Object.hasOwn(options, 'defaultRoute')
    ? options.defaultRoute
    : { provider: 'provider-a', model: 'model-a' };
  services.set('subagentModelSelection', {
    defaultRoute: () => (typeof defaultRoute === 'function' ? defaultRoute() : defaultRoute),
  });
  services.set('llm', {
    async resolveModelInfo(provider, model, signal) {
      resolveCalls.push({ provider, model, signal });
      if (options.resolveError !== undefined) throw options.resolveError;
      return { reasoning: options.reasoning };
    },
  });
  const ctx = {
    get: (name) => services.get(name),
    effect: (create) => {
      const dispose = create();
      if (typeof dispose === 'function') disposers.push(dispose);
      return dispose;
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  };
  const service = new FakeSubagentRuntime(ctx);
  services.set('subagents', service);
  return {
    ctx, service, requests, resolveCalls, services,
    dispose: () => { for (const dispose of disposers.splice(0)) dispose(); },
  };
}

const maxReasoning = { efforts: [{ id: 'low', name: 'Low' }, { id: 'max', name: 'Max' }] };

function specWith(options) {
  return { provider: 'spawn', prompt: [{ type: 'text', text: 'work' }], signal: new AbortController().signal, ...options };
}

test('boosts a child started on the configured default route with no effort', async () => {
  const h = harness({ reasoning: maxReasoning });
  plugin.apply(h.ctx);
  const original = specWith({ agentOptions: { provider: 'provider-a', model: 'model-a', reasoningEffort: undefined } });
  const result = await h.service.startActivation(original);
  assert.deepEqual(result, { kind: 'activation', name: 'child' });
  assert.equal(h.requests[0].agentOptions.reasoningEffort, 'max');
  assert.equal(original.agentOptions.reasoningEffort, undefined, 'caller spec must not be mutated');
  assert.notEqual(h.requests[0], original, 'a new spec is delivered');
  assert.deepEqual(h.resolveCalls.map(call => [call.provider, call.model]), [['provider-a', 'model-a']]);
  h.dispose();
});

test('keeps an explicit effort unchanged', async () => {
  const h = harness({ reasoning: maxReasoning });
  plugin.apply(h.ctx);
  const original = specWith({ agentOptions: { provider: 'provider-a', model: 'model-a', reasoningEffort: 'low' } });
  await h.service.startActivation(original);
  assert.equal(h.requests[0], original);
  assert.equal(h.requests[0].agentOptions.reasoningEffort, 'low');
  assert.equal(h.resolveCalls.length, 0);
  h.dispose();
});

test('leaves a route other than the configured default model untouched', async () => {
  const h = harness({ reasoning: maxReasoning, defaultRoute: { provider: 'provider-b', model: 'model-b' } });
  plugin.apply(h.ctx);
  const original = specWith({ agentOptions: { provider: 'provider-a', model: 'model-a' } });
  await h.service.startActivation(original);
  assert.equal(h.requests[0], original);
  assert.equal(h.resolveCalls.length, 0);
  h.dispose();
});

test('does nothing when no default model is configured', async () => {
  const h = harness({ reasoning: maxReasoning, defaultRoute: undefined });
  plugin.apply(h.ctx);
  const original = specWith({ agentOptions: { provider: 'provider-a', model: 'model-a' } });
  await h.service.startActivation(original);
  assert.equal(h.requests[0], original);
  assert.equal(h.resolveCalls.length, 0);
  h.dispose();
});

test('picks the highest advertised level when the model does not offer max', async () => {
  const h = harness({
    reasoning: { efforts: [{ id: 'off' }, { id: 'medium' }, { id: 'xhigh' }] },
  });
  plugin.apply(h.ctx);
  await h.service.startActivation(specWith({ agentOptions: { provider: 'provider-a', model: 'model-a' } }));
  assert.equal(h.requests[0].agentOptions.reasoningEffort, 'xhigh');
  h.dispose();
});

test('does nothing for a model that advertises only off or no efforts', async () => {
  for (const reasoning of [{ efforts: [{ id: 'off' }] }, undefined, { efforts: [] }]) {
    const h = harness({ reasoning });
    plugin.apply(h.ctx);
    const original = specWith({ agentOptions: { provider: 'provider-a', model: 'model-a' } });
    await h.service.startActivation(original);
    assert.equal(h.requests[0], original);
    h.dispose();
  }
});

test('a model-info failure does not break child startup', async () => {
  const h = harness({ reasoning: maxReasoning, resolveError: new Error('provider down') });
  plugin.apply(h.ctx);
  const original = specWith({ agentOptions: { provider: 'provider-a', model: 'model-a' } });
  const result = await h.service.startActivation(original);
  assert.deepEqual(result, { kind: 'activation', name: 'child' });
  assert.equal(h.requests[0], original);
  h.dispose();
});

test('a second apply does not double-wrap the runtime', async () => {
  const h = harness({ reasoning: maxReasoning });
  plugin.apply(h.ctx);
  plugin.apply(h.ctx);
  await h.service.startActivation(specWith({ agentOptions: { provider: 'provider-a', model: 'model-a' } }));
  assert.equal(h.requests[0].agentOptions.reasoningEffort, 'max');
  assert.equal(h.resolveCalls.length, 1);
  h.dispose();
});

test('patches the service behind the Cordis traceable proxy', async () => {
  const h = harness({ reasoning: maxReasoning });
  const raw = h.services.get('subagents');
  const original = Symbol.for('cordis.original');
  const proxy = new Proxy(raw, {
    get(target, prop, receiver) {
      if (prop === original) return target;
      return Reflect.get(target, prop, receiver);
    },
  });
  h.services.set('subagents', proxy);
  plugin.apply(h.ctx);
  await raw.startActivation(specWith({ agentOptions: { provider: 'provider-a', model: 'model-a' } }));
  assert.equal(h.requests[0].agentOptions.reasoningEffort, 'max');
  h.dispose();
});

test('disposing the plugin turns the installed wrapper back into a pass-through', async () => {
  const h = harness({ reasoning: maxReasoning });
  plugin.apply(h.ctx);
  h.dispose();
  const original = specWith({ agentOptions: { provider: 'provider-a', model: 'model-a' } });
  await h.service.startActivation(original);
  assert.equal(h.requests[0], original);
  assert.equal(h.resolveCalls.length, 0);
});

test('highestEffort prefers max and tolerates bare effort ids', () => {
  assert.equal(plugin.highestEffort({ efforts: [{ id: 'high' }, { id: 'max' }] }), 'max');
  assert.equal(plugin.highestEffort({ efforts: ['high', 'medium'] }), 'high');
  assert.equal(plugin.highestEffort({ efforts: [{ id: 'OFF' }] }), undefined);
  assert.equal(plugin.highestEffort(undefined), undefined);
});
