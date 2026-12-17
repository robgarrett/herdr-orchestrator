# Product integrations

Product implementation belongs in `src/adapters/<product>/`. Generic coordinator,
fleet, MCP, state, and Herdr transport code must not import a product SDK or
interpret native session IDs, status records, or client configuration formats.

`AgentIntegration` supplies independent capabilities:

- `createAdapter`: native worker lifecycle and history.
- `createParentResolver`: verify the **main agent's** native session in Herdr.
- `createViewer`: present this product's **worker** sessions. Declare
  `mode: "interactive"` only when the human can use the native session; omit
  it for read-only presentation. Presentation opens after dispatch when
  ownership is verified.
- `client`: main-agent MCP configuration and installation locations.
- `runtimeDependencies`: dependency names checked during installation.

Register runtime integrations in `src/adapters/index.ts`. The runtime builds
adapter, parent, and viewer registries from them. Viewers route by the saved
worker adapter; parent verification routes by the saved coordinator adapter.
Unsupported presentation fails closed without substituting another product.
`createCoordinatorRuntime({integrations})` accepts a custom registry for embedding.

Installation metadata is also registered in `src/distribution/clients.ts`, which
must remain usable without installed runtime SDKs. Keep it lightweight: do not
import runtime adapters or SDKs from a product's installation module. The shipped
default selection/dependencies are composed in `defaults.ts`.

The MCP **server** is product-neutral. MCP **client configuration** is not:
`scripts/install.ts --client ID` selects a registered client's format and skill
location independently of the default worker adapter in `orchestrator.json`.
Only OpenCode ships as an MCP client; selecting an unregistered client is an error.
The local Dummy integration also implements the adapter, parent and interactive
viewer contracts. It echoes rather than performing work, and uses a separate
persistent local SQLite database. See [the dummy guide](../../README.md#try-the-dummy-agent).

OpenCode implementation:

- `src/adapters/opencode/integration.ts`: capability wiring.
- `src/adapters/opencode/installation.ts`: OpenCode V2 MCP definition.
- `src/adapters/opencode/herdr/`: parent records, GET-only reader, native
  terminal launcher, and legacy read-only viewer.

The presentation contract has no permission-decision method. The native harness
remains authoritative. Saved read-only viewers using the previous CLI path can
still be inspected, but that obsolete command is never relaunched.
