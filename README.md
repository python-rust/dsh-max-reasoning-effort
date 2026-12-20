# dsh-max-reasoning-effort

Switching models must land on the highest reasoning effort the target model
advertises (Max when offered) instead of whatever the Host falls back to.

This is a client-only decoration of the `modelDirectories` service:

- it wraps `ModelDirectory.prototype.select()`, so a **provider/model change**
  replaces the effort with the highest advertised level (`max` when offered);
- changing the effort of the **same** model — including picking the provider
  default (`Default`, an absent effort) — is passed through untouched;
- it never changes provider/model, never mutates the caller's selection object,
  and does nothing when the target model advertises no reasoning levels (or only
  `off`, where naming an effort is the same request as naming none).

Why not a profile config: `llm-pi-ai`'s `providers.<route>.reasoning` and
`llm-deepseek`'s `reasoningEffort` accept exactly one level for a whole route,
so they cannot pick "the highest one this model supports". They also pin the
default for every non-user call (session titles, subagents, compaction), while
this plugin only touches an explicit user model switch.

## Compatibility

- DSH: `^0.3.0-rc.4` (`engines.dsh`), validated against 0.3.0-rc.4.
- No `engines.node` is declared: the host half uses no Node APIs and the client half runs in the browser.
- The host compatibility preflight checks `engines.dsh`, so an out-of-range DSH upgrade stops
  this bundle from loading instead of silently running against changed private
  `modelDirectories` internals (see Failure modes).

## Install (desktop profile)

Package lives at
`/Users/pythonrust/Desktop/projects/plugin/dsh-max-reasoning-effort`
and is referenced from the profile as a `link:` dependency plus a bundle layer:

```jsonc
// ~/.dsh/profiles/desktop/package.json
"dependencies": { "dsh-max-reasoning-effort": "link:/Users/pythonrust/Desktop/projects/plugin/dsh-max-reasoning-effort" },
"dsh": { "profile": { "bundles": [ ..., "dsh-max-reasoning-effort" ] } }
```

A new Loader entry is composed at boot, so the desktop app must be restarted
once. After that, edits to `lib/client.js` are picked up by the client HMR
watcher on a page reload.

## Verify

Browser devtools console:

```js
__DSH_MAX_EFFORT__   // { applied: true, boosts: 0, last: null }
```

Switch to another model, then check `boosts` / `last`. A switch the Host refuses
still shows up as the usual model-selection error.

## Failure modes

- **Service absent** (model-selection plugin disabled): the injected apply never
  runs; the plugin is inert and silent.
- **Catalog not loaded**: no advertised efforts are known, so the selection is
  left alone and the Host default applies.
- **Addressed subagent session**: `select()` refuses before any effort is sent;
  this plugin does not bypass that check.
- **Private API**: `directoryFor`, `ModelDirectory.select`,
  `catalog.reasoningFor` and `store.getSnapshot()` are internal faces of
  `@deepseek-ai/dsh-client-ui-model-selection`. If a version bump changes their
  shape, `install()` degrades to a no-op instead of throwing.
- **Reloaded dependency**: reloading the model-selection plugin via HMR replaces
  the class the wrapper was installed on. Reload the page.
