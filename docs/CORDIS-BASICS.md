# Cordis basics — the subset we use

DSH plugins are cordis plugins. Cordis is a big framework; game-harness
uses a small subset. This doc is the operational cheat-sheet for that
subset. Skip everything else.

## Plugin shape

A cordis plugin is a module that exports:

```ts
export const name: string;      // stable id
export const inject: string[];  // services required at load
export function apply(ctx: Context, config?: Config): void;
```

`apply()` is called once when the plugin mounts. Registrations happen
here; the returned scope is what cordis disposes on unload.

Example (from `dsh-plugin-plan-router`):

```ts
export const name = 'game-harness-plan-router';
export const inject = ['tools'];
export function apply(ctx: Context, config: Config = {}): void {
  ctx.effect(() => ctx.tools.register(defineTool({ ... })));
}
```

## ctx.effect

`ctx.effect(setup)` runs `setup()` immediately AND registers its return
value as a disposer that fires when the plugin scope unmounts. Use for
any registration that returns a disposer:

```ts
ctx.effect(() => ctx.tools.register(myTool));  // tool auto-unregisters
ctx.effect(() => {
  const stop = ctx.on('foo', handler);
  return stop;                                  // event auto-unsubscribes
});
```

## ctx.on

Subscribe to a cordis event. Returns a disposer. Wrap in `ctx.effect`
so the subscription is tied to plugin lifetime:

```ts
ctx.effect(() =>
  ctx.on('route/updated', (payload) => { ... }),
);
```

Event names we ourselves emit:
- `route/updated` — plan-router → plan-executor + web-transport
- `map/projected` — map-generator → web-transport
- `step/updated` — plan-executor → web-transport
- `judge/verdict` — plan-executor → web-transport
- `worker/status` — plan-executor → web-transport

## Services (`ctx.<name>`)

DSH publishes services as named properties on the context. Injecting a
service = looking it up by name. Standard published services we use:

| ctx key | package | shape |
|---|---|---|
| `tools` | dsh-tools | `.register(def) → disposer` |
| `agents` | dsh-agent | agent registry |
| `agentLoop` | dsh-agent-loop | boot-time agent factory (config-driven) |
| `subagents` | dsh-subagent | `.start(name, req) → run` |
| `llm` | dsh-llm | adapter registry + streaming call |
| `session` | dsh-session | session log service |
| `personae` | game-harness-persona-registry | our persona catalog |
| `judge` | game-harness-judge-external | our Judge daemon client |
| `planExecutor` | game-harness-plan-executor | our DAG walker |
| `webTransport` | game-harness-web-transport | our /ws + projector |

To provide a service from your plugin, assign it to `ctx`:

```ts
(ctx as unknown as { myService: MyService }).myService = new MyService(...);
```

(A more idiomatic cordis pattern is `class extends Service` with
`static inject`, but property assignment is the least-magical form and
what our plugins currently use.)

## defineTool

DSH's `dsh-tools` helper for typed tool registration:

```ts
import { defineTool } from '@deepseek-ai/dsh-tools';

ctx.tools.register(defineTool({
  name: 'route_plan',
  description: '把用户目标分解为 DAG...',
  parameters: {
    title:  { type: 'string', required: true },
    steps:  { type: 'array', required: true, items: { ... } },
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,     // ← REQUIRED, DSH rejects loose objects
      properties: { ... },
    },
    render(args, value) {
      return [{ type: 'text', text: `Route accepted — ...` }];
    },
  },
  async execute(args, exec) {
    // args is typed from the parameters schema
    // exec.signal is required and readonly
    return { ... };  // matches output.schema
  },
}));
```

**Gotchas encountered during migration**:
- Object params + `output.schema` object nodes REQUIRE explicit
  `additionalProperties: false` (or `true`). Missing this = plugin
  rejected at load with `JsonSchemaError`.
- `.execute` must not throw for control-flow reasons; use failure
  results in the return value instead. Errors surface via
  `tools/pre-execute` policy or `tools/execute` around-wrappers.

## LlmAdapter

Extend the abstract class and register:

```ts
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
class MyAdapter extends LlmAdapter {
  stream(options): AsyncIterable<StreamChunk> { ... }
  // + optional providerInfo, providerRetryPolicy, listModels, resolveModel
}
ctx.effect(() => ctx.llm.registerAdapter(['my-provider'], new MyAdapter(...)));
```

Chunk protocol (yield from `.stream`):
- `block-start { index, blockType }`
- `text-delta { index, text }`  |  `reasoning-delta { index, text }`
- `tool-call-delta { index, id, name?, argumentsDelta }`
- `block-end { index, block }`
- `usage { usage: TokenUsage }`  (before finish)
- `finish { reason: FinishReason, replayState? }`  (exactly one, last)

Our `dsh-plugin-llm-kimi` cheats by reusing `DeepSeekAdapter` from
`@deepseek-ai/dsh-llm-deepseek` since kimi speaks OpenAI-compatible
SSE. See `packages/dsh-plugin-llm-kimi/src/index.ts`.

## cordis.yml

Profile composition file. Format:

```yaml
- id: <local-id>
  name: '<package-name>'
  config: { ... }
  disabled: <bool>
```

`!!js <expression>` embeds a JS expression evaluated at compose-time.
Deep dive: run `pnpm --filter @game-harness/dsh-runtime dump-default`
to see the full base plugin list.

## Not covered

Things cordis / DSH can do that we deliberately don't use:
- `class extends Service` inheritance (we use property assignment)
- `agent-presets` directory system (we use per-start persona options)
- ACP transport (SDK client via stdio JSON-RPC — for future clients)
- HMR overlay (`--patch overlay.yml`)
- Code mode presentation (`tools.mode: code | both`)

Add to this doc if you start using one — future you will thank present
you.
