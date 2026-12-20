window.__ModuleLoader__.load({
	id: "dsh-max-reasoning-effort",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		/**
		 * Browser half: decorate the `modelDirectories` service so a *model switch*
		 * carries the highest reasoning effort the target model advertises.
		 *
		 * The composer seat keeps the directory it was injected with, and the
		 * resolver keeps one directory per session binding, so patching only the
		 * resolver's `directoryFor` would miss directories created before this
		 * plugin applied. `ModelDirectory.prototype.select` is patched instead,
		 * which reaches every instance, old and new.
		 *
		 * Both switch paths — the composer's model menu and the `/model` command —
		 * settle in `ModelDirectory.select(selection)`, so one wrapper covers both.
		 */

		/** Service this plugin decorates; Cordis holds `apply` until it is provided. */
		const inject = ["modelDirectories"];

		/** Escalation order both shipped adapters advertise. */
		const ESCALATION = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

		/** Global markers: a hot re-apply of this bundle must not double-wrap. */
		const INSTALLED = Symbol.for("dsh-max-reasoning-effort/installed");
		const PATCHED = Symbol.for("dsh-max-reasoning-effort/select-patched");
		/**
		 * Decision logic published by the newest bundle instance. The single
		 * installed wrapper reads it at call time, so an HMR re-apply replaces the
		 * behavior without re-patching the class.
		 */
		const LOGIC = Symbol.for("dsh-max-reasoning-effort/logic");

		/** Observable trace so a load and a boost can be confirmed without a debugger. */
		const debug = { applied: false, boosts: 0, last: null };
		globalThis.__DSH_MAX_EFFORT__ = debug;

		/** Lower-cased effort id of an advertised level (`{ id, name }` or a bare id). */
		function levelOf(effort) {
			const id = typeof effort === "string" ? effort : effort?.id;
			return typeof id === "string" ? id.toLowerCase() : "";
		}

		/**
		 * Highest advertised reasoning effort.
		 * A known escalation order decides; array order is the fallback the adapters
		 * already document as least→greatest. A model that offers only `off` yields
		 * nothing, because naming `off` sends the same request as naming no effort —
		 * leaving the provider default in place is the honest outcome there.
		 * @param reasoning - the model's advertised `{ efforts, defaultEffort? }`.
		 * @returns the effort id to send, or undefined to leave the selection alone.
		 */
		function highestEffort(reasoning) {
			const efforts = reasoning?.efforts;
			if (!Array.isArray(efforts) || efforts.length === 0) return undefined;
			const usable = efforts.filter((effort) => effort != null && levelOf(effort) !== "" && levelOf(effort) !== "off");
			if (usable.length === 0) return undefined;
			const named = usable.find((effort) => levelOf(effort) === "max");
			if (named !== undefined) return named.id;
			let best = usable[0];
			let bestRank = rank(levelOf(best));
			for (const effort of usable) {
				const level = levelOf(effort);
				const candidate = rank(level);
				if (candidate >= bestRank) {
					best = effort;
					bestRank = candidate;
				}
			}
			return best.id;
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
		 * Advertised reasoning metadata for the target model. `catalog.reasoningFor`
		 * is the same face the picker renders from and also covers models whose
		 * provider group failed to load; the directory snapshot is the fallback.
		 * @param directory - the session's ModelDirectory.
		 * @param selection - `{ provider, model }` being selected.
		 * @returns `{ efforts, defaultEffort? }` or undefined.
		 */
		function reasoningOf(directory, selection) {
			try {
				const fromCatalog = directory.catalog?.reasoningFor?.(selection);
				if (fromCatalog !== undefined) return fromCatalog;
			} catch {
				/* private face; a shape change must not break selecting */
			}
			try {
				const groups = directory.store?.getSnapshot?.().groups;
				if (!Array.isArray(groups)) return undefined;
				for (const group of groups) {
					if (group?.id !== selection.provider) continue;
					for (const model of group.models ?? []) if (model?.id === selection.model) return model.reasoning;
				}
			} catch {
				/* snapshot shape changed */
			}
			return undefined;
		}

		/**
		 * Whether this selection really switches provider or model. The snapshot's
		 * `current` is the committed selection and still holds the old route while
		 * `select()` runs (it writes only status/pending; the durable projection
		 * lands later), so it is the right comparison base. A null `current` means
		 * no committed model yet — not a switch, leave the request alone.
		 * @param directory - the session's ModelDirectory.
		 * @param selection - `{ provider, model }` being selected.
		 * @returns whether the target differs from the current model.
		 */
		function isModelSwitch(directory, selection) {
			const current = directory.store?.getSnapshot?.().current;
			if (current === null || current === undefined) return false;
			return current.provider !== selection.provider || current.model !== selection.model;
		}

		/**
		 * Fill in the highest effort for a switch and leave every other call intact.
		 * Changing the effort of the same model (the Effort menu, including the
		 * explicit "Default" entry, which is an absent effort) must keep the user's
		 * choice, so it never enters here.
		 * @param directory - the session's ModelDirectory.
		 * @param selection - the caller's `{ provider, model, reasoningEffort? }`.
		 * @returns the original object, or a copy carrying the boosted effort.
		 */
		function boost(directory, selection) {
			if (selection === null || typeof selection !== "object") return selection;
			if (!isModelSwitch(directory, selection)) return selection;
			const effort = highestEffort(reasoningOf(directory, selection));
			if (effort === undefined) return selection;
			debug.boosts += 1;
			debug.last = { provider: selection.provider, model: selection.model, reasoningEffort: effort };
			return { ...selection, reasoningEffort: effort };
		}

		/**
		 * Wrap `select` on a class prototype (preferred) or one instance (fallback).
		 * @param holder - prototype or instance carrying `select`.
		 * @returns whether the holder now carries the wrapper.
		 */
		function patchSelect(holder) {
			if (holder === null || (typeof holder !== "object" && typeof holder !== "function")) return false;
			if (holder[PATCHED] === true) return true;
			const original = holder.select;
			if (typeof original !== "function") return false;
			const patched = function select(selection) {
				const logic = globalThis[LOGIC];
				return original.call(this, logic === undefined ? selection : logic.boost(this, selection));
			};
			try {
				Object.defineProperty(holder, "select", { value: patched, writable: true, configurable: true, enumerable: false });
				Object.defineProperty(holder, PATCHED, { value: true, configurable: true });
			} catch {
				return false;
			}
			return true;
		}

		/**
		 * Patch one directory's class so every instance — including one captured
		 * before this plugin applied — resolves the wrapper.
		 * @param directory - a ModelDirectory instance.
		 */
		function harden(directory) {
			if (directory === null || typeof directory !== "object") return;
			let proto;
			try {
				proto = Object.getPrototypeOf(directory);
			} catch {
				proto = undefined;
			}
			if (proto !== undefined && proto !== null && patchSelect(proto)) return;
			patchSelect(directory);
		}

		/**
		 * Unwrap Cordis's traceable service proxy so the wrapper lands on the real
		 * instance (writes through the proxy would bind `this` to a shadow receiver).
		 * @param service - value returned by `ctx.get('modelDirectories')`.
		 * @returns the underlying service instance when unwrapping is possible.
		 */
		function unwrap(service) {
			try {
				const original = require("@deepseek-ai/cordis").symbols?.original;
				if (typeof original === "symbol" && service[original] !== undefined) return service[original];
			} catch {
				/* cordis is a platform seed; a missing export is not fatal */
			}
			return service;
		}

		/**
		 * Harden directories that already exist on the resolver. Harden one and the
		 * shared prototype carries the wrapper to the rest.
		 * @param service - raw `ModelDirectoryResolver` instance.
		 */
		function hardenLive(service) {
			try {
				for (const directory of service.live?.directories?.values ?? []) harden(directory);
			} catch {
				/* private bookkeeping; the first directoryFor call still patches the class */
			}
		}

		/**
		 * Install the resolver wrapper on the service instance.
		 * @param service - raw `ModelDirectoryResolver` instance.
		 */
		function install(service) {
			if (service === null || (typeof service !== "object" && typeof service !== "function")) return;
			const self = unwrap(service);
			if (self === null || typeof self !== "object") return;
			globalThis[LOGIC] = { boost };
			debug.applied = true;
			if (self[INSTALLED] === true) {
				hardenLive(self);
				return;
			}
			const originalDirectoryFor = self.directoryFor;
			if (typeof originalDirectoryFor !== "function") return;
			try {
				self.directoryFor = function directoryFor(sessionId) {
					const directory = originalDirectoryFor.call(self, sessionId);
					harden(directory);
					return directory;
				};
			} catch {
				return;
			}
			self[INSTALLED] = true;
			hardenLive(self);
		}

		/**
		 * Client plugin body: decorate the model-selection service for this page.
		 * @param ctx - client root context; the service is provided by
		 *   `@deepseek-ai/dsh-client-ui-model-selection`.
		 */
		function apply(ctx) {
			const service = ctx.get("modelDirectories");
			if (service === undefined) return;
			install(service);
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
