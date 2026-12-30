# dsh-max-reasoning-effort

Switching models must land on the highest reasoning effort the target model
advertises (Max when offered) instead of whatever the Host falls back to.

The plugin has two halves that share the same advertised-effort rule:

- **Browser half** decorates the `modelDirectories` service:
  - wraps `ModelDirectory.prototype.select()`, so a **provider/model change**
    replaces the effort with the highest advertised level (`max` when offered);
  - changing the effort of the **same** model — including picking the provider
    default (`Default`, an absent effort) — is passed through untouched;
  - it never changes provider/model, never mutates the caller's selection object,
    and does nothing when the target model advertises no reasoning levels (or only
    `off`, where naming an effort is the same request as naming none).
- **Host half** decorates the subagent runtime:
  - wraps `SubagentRuntime.prototype.startActivation()`, so a subagent started on
    the **subagent default model** setting (`subagentModelSelection.defaultRoute()`)
    with no explicit `reasoningEffort` gets the highest level its target model
    advertises. `tool-subagent` deliberately clears inherited effort when that
    default route is used, so without this half the child runs at the model
    default;
  - explicit efforts, parent inheritance, and every other child route are
    untouched;
  - nothing changes when the subagent default model is unset (follow parent),
    when the target model advertises no levels beyond `off`, or when the model
    capability lookup is unavailable.

Why not a profile config: `llm-pi-ai`'s `providers.<route>.reasoning` and
`llm-deepseek`'s `reasoningEffort` accept exactly one level for a whole route,
so they cannot pick "the highest one this model supports". They also pin the
default for every non-user call (session titles, subagents, compaction), while
this plugin only touches an explicit user model switch and the configured
subagent default model. The subagent default-model setting stores only a
provider/model route and `tool-subagent` resolves it with `reasoningEffort: undefined`,
so no static profile value can attach the highest level to whatever model the
user picks there.

## Compatibility

- DSH: `^0.4.0-rc.1` (`engines.dsh`) — supported on DSH >= 0.4 only (0.3 and older are not supported); validated against 0.4.0-rc.1.
- No `engines.node` is declared: the host half uses no Node APIs and the client half runs in the browser.
- The host compatibility preflight checks `engines.dsh`, so an out-of-range DSH upgrade stops
  this bundle from loading instead of silently running against changed private
  `modelDirectories` or `SubagentRuntime` internals (see Failure modes).

## Install

This repository is installed straight from GitHub. It ships its built files, so
installation needs no build step and no install-script approval.

> The npm package `dsh-max-reasoning-effort` is a different project, not this
> repository. Install this repository with the GitHub spec below.

### From the DSH app

1. Open **Plugins** in the sidebar.
2. Select **Add plugin**.
3. Enter `github:python-rust/dsh-max-reasoning-effort` and confirm.
4. Select **Enable now** after installation.

### From the CLI

Install into the profile you launch DSH with:

```sh
dsh plugin --profile <profile> add github:python-rust/dsh-max-reasoning-effort
```

For the official desktop app, use the in-app **Plugins → Add plugin** dialog:
`desktop` is reserved for the app, so the CLI path is for other profiles such
as `web`.

Git installs are source snapshots and do not update themselves. To upgrade,
reinstall the same spec, or pin a revision with `#<commit>`. To work from a
local checkout instead, use `dsh plugin --profile <profile> add link:/path/to/repo`.

The plugin has no settings page and adds no tools or commands. After enabling
it, switching models in the composer or with `/model` selects the highest
reasoning effort the new model advertises.

## Verify

Browser devtools console:

```js
__DSH_MAX_EFFORT__   // { applied: true, boosts: 0, last: null }
```

Switch to another model, then check `boosts` / `last`. A switch the Host refuses
still shows up as the usual model-selection error.

To verify the subagent half, configure a **subagent default model** that differs
from the parent, start a delegation, and confirm the child's initial model
selection carries the target model's highest effort (for example `max`). In the
Host process the plugin also exposes `globalThis.__DSH_MAX_EFFORT_HOST__`
(`{ applied, boosts, last }`) for debugging.

## Failure modes

- **Service absent** (model-selection plugin or subagent service disabled): the
  matching half never applies; the plugin is inert and silent.
- **Catalog not loaded**: no advertised efforts are known, so the selection is
  left alone and the Host default applies.
- **Addressed subagent session**: `select()` refuses before any effort is sent;
  this plugin does not bypass that check.
- **Private API (browser)**: `directoryFor`, `ModelDirectory.select`,
  `catalog.reasoningFor` and `store.getSnapshot()` are internal faces of
  `@deepseek-ai/dsh-client-ui-model-selection`. If a version bump changes their
  shape, `install()` degrades to a no-op instead of throwing.
- **Private API (host)**: `SubagentRuntime.startActivation`,
  `subagentModelSelection.defaultRoute` and `llm.resolveModelInfo` are internal
  faces of `@deepseek-ai/dsh-subagent`, `@deepseek-ai/dsh-tool-subagent` and
  `@deepseek-ai/dsh-llm`. A shape change in the first makes the wrapper inert;
  a missing or failing capability lookup leaves the child on its model default.
- **Reloaded dependency**: reloading the model-selection plugin via HMR replaces
  the class the wrapper was installed on. Reload the page.
- **Reloaded subagent plugin**: reloading `@deepseek-ai/dsh-subagent` replaces
  the class the host wrapper was installed on. Reload the profile.

## License

MIT. See [LICENSE](LICENSE).
