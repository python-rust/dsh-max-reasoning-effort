/**
 * Max reasoning effort plugin, host half.
 *
 * The browser half decorates `modelDirectories` so a user model switch lands on
 * the highest effort the target advertises. The subagent default-model setting
 * never passes through that picker: `tool-subagent` resolves it here on the
 * Host and clears inherited effort so the selected model's default applies.
 * This half decorates `SubagentRuntime.startActivation` so a child started on
 * that configured default route, without an explicit effort, gets the highest
 * advertised effort instead of the model default.
 *
 * The package also needs this live host Loader entry so `dsh-client-modules`
 * scans its `dsh.client` declaration and ships the browser half through
 * `exports["./client"]`.
 */

export const name = 'max-reasoning-effort';

/** Service this half waits for; it owns every child startup. */
export const inject = ['subagents'];

/** Escalation order both shipped adapters advertise; keep aligned with client.js. */
const ESCALATION = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** Cordis's own unwrap symbol; `Symbol.for` so a second copy of this plugin agrees. */
const SERVICE_ORIGINAL = Symbol.for('cordis.original');
/** Global markers: a hot re-apply of this bundle must not double-wrap. */
const INSTALLED = Symbol.for('dsh-max-reasoning-effort/host-installed');
const PATCHED = Symbol.for('dsh-max-reasoning-effort/start-activation-patched');
/**
 * Decision logic published by the newest bundle instance. The single installed
 * wrapper reads it at call time, so an HMR re-apply replaces the behavior
 * without re-patching the class.
 */
const LOGIC = Symbol.for('dsh-max-reasoning-effort/host-logic');

/** Observable trace so a host boost can be confirmed without a debugger. */
const debug = { applied: false, boosts: 0, last: null };
globalThis.__DSH_MAX_EFFORT_HOST__ = debug;

/** Lower-cased effort id of an advertised level (`{ id, name }` or a bare id). */
function levelOf(effort) {
  const id = typeof effort === 'string' ? effort : effort?.id;
  return typeof id === 'string' ? id.toLowerCase() : '';
}

/**
 * Rank of one effort id inside the escalation order.
 * Unknown ids rank below known ones so a relabelled or vendor-specific tier
 * cannot silently outrank `max`.
 * @param level - lower-cased effort id.
 * @returns numeric rank; -1 for an unknown id.
 */
function rank(level) {
  const index = ESCALATION.indexOf(level);
  return index === -1 ? -1 : index;
}

/**
 * Highest advertised reasoning effort, using the same rule as the browser half.
 * A model that offers only `off` yields nothing: naming `off` is the same
 * request as naming no effort, so leaving the provider default in place is the
 * honest outcome there.
 * @param reasoning - the model's advertised `{ efforts, defaultEffort? }`.
 * @returns the effort id to send, or undefined to leave the selection alone.
 */
export function highestEffort(reasoning) {
  const efforts = reasoning?.efforts;
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined;
  const usable = efforts.filter((effort) => {
    const level = levelOf(effort);
    return effort != null && level !== '' && level !== 'off';
  });
  if (usable.length === 0) return undefined;
  const named = usable.find((effort) => levelOf(effort) === 'max');
  if (named !== undefined) return typeof named === 'string' ? named : named.id;
  let best = usable[0];
  let bestRank = rank(levelOf(best));
  for (const effort of usable) {
    const candidate = rank(levelOf(effort));
    if (candidate >= bestRank) {
      best = effort;
      bestRank = candidate;
    }
  }
  return typeof best === 'string' ? best : best.id;
}

/**
 * Take a service method off the Cordis traceable proxy chain.
 * `ctx.get()` hands back a proxy whose reads create fresh wrappers; a patch
 * installed through it lands on a value nobody else reads. Cordis exposes the
 * target itself under `cordis.original`, and the chain can be several proxies
 * deep.
 * @param value - service value read from the context or as `this`.
 * @returns the innermost provider, or the value itself when it is not a proxy.
 */
function unwrapService(value) {
  let current = value;
  for (let hop = 0; hop < 8; hop += 1) {
    const original = current?.[SERVICE_ORIGINAL];
    if (original === undefined || original === current || typeof original !== 'object') break;
    current = original;
  }
  return current;
}

/**
 * Add max effort to a child started on the configured default route when the
 * delegation left the effort to the model default. Explicit efforts, parent
 * inheritance, and every other route stay untouched.
 * @param ctx - a Cordis context able to read global services.
 * @param spec - the SubagentActivationSpec handed to startActivation.
 * @returns the original spec, or a copy carrying the boosted effort.
 */
async function boostSpec(ctx, spec) {
  if (spec === null || typeof spec !== 'object') return spec;
  const options = spec.agentOptions;
  if (options === null || typeof options !== 'object') return spec;
  // Only an omitted effort is filled; an explicit one (including `off`) is the
  // caller's decision and is never rewritten here.
  if (options.reasoningEffort !== undefined) return spec;
  const provider = options.provider;
  const model = options.model;
  if (typeof provider !== 'string' || provider === '' || typeof model !== 'string' || model === '') return spec;

  let defaultRoute;
  try {
    defaultRoute = ctx?.get?.('subagentModelSelection')?.defaultRoute?.();
  } catch {
    return spec;
  }
  if (defaultRoute === null || typeof defaultRoute !== 'object') return spec;
  if (defaultRoute.provider !== provider || defaultRoute.model !== model) return spec;

  let llm;
  try {
    llm = ctx?.get?.('llm');
  } catch {
    return spec;
  }
  if (llm === undefined || llm === null) return spec;

  let info;
  try {
    info = await llm.resolveModelInfo(provider, model, spec.signal);
  } catch {
    // A capability lookup failure must never turn a valid delegation into a
    // failed one; the original start still reports its own error.
    return spec;
  }
  const effort = highestEffort(info?.reasoning);
  if (effort === undefined) return spec;

  debug.boosts += 1;
  debug.last = { provider, model, reasoningEffort: effort };
  return { ...spec, agentOptions: { ...options, reasoningEffort: effort } };
}

/**
 * Wrap `startActivation` on a class prototype (preferred) or one instance.
 * @param holder - prototype or instance carrying `startActivation`.
 * @returns whether the holder now carries the wrapper.
 */
function patchStartActivation(holder) {
  if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return false;
  if (holder[PATCHED] === true) return true;
  const original = holder.startActivation;
  if (typeof original !== 'function') return false;
  const patched = async function startActivation(spec) {
    const logic = globalThis[LOGIC];
    let next = spec;
    if (logic !== undefined) {
      try {
        next = await logic.prepare(spec);
      } catch {
        next = spec;
      }
    }
    return original.call(unwrapService(this), next);
  };
  try {
    Object.defineProperty(holder, 'startActivation', {
      value: patched, writable: true, configurable: true, enumerable: false,
    });
    Object.defineProperty(holder, PATCHED, { value: true, configurable: true });
  } catch {
    return false;
  }
  return true;
}

/**
 * Install the wrapper against the live subagent runtime.
 * @param ctx - plugin context used for service lookups.
 * @param service - `ctx.get('subagents')`.
 */
function install(ctx, service) {
  const self = unwrapService(service);
  if (self === null || (typeof self !== 'object' && typeof self !== 'function')) return;
  const logic = { prepare: (spec) => boostSpec(self.ctx ?? ctx, spec) };
  globalThis[LOGIC] = logic;
  debug.applied = true;
  // A reload or disable drops the shared decision logic, so the wrapper left on
  // the class becomes a pass-through instead of keeping a stale bundle active.
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      if (globalThis[LOGIC] !== logic) return;
      delete globalThis[LOGIC];
      debug.applied = false;
    });
  }
  if (self[INSTALLED] === true) return;
  let proto;
  try {
    proto = Object.getPrototypeOf(self);
  } catch {
    proto = undefined;
  }
  const mark = () => {
    try {
      self[INSTALLED] = true;
      return true;
    } catch {
      return false;
    }
  };
  if (proto !== undefined && proto !== null && patchStartActivation(proto)) {
    mark();
    return;
  }
  if (patchStartActivation(self)) mark();
}

/**
 * Host plugin body: decorate the subagent runtime for this process.
 * @param ctx - host root context; `subagents` is injected by the loader.
 */
export function apply(ctx) {
  const service = ctx.get('subagents');
  if (service === undefined) return;
  install(ctx, service);
}
