---
'@apollo/subgraph': minor
---

Validate that each representation passed to `_entities` includes all fields of at least one of the entity's `@key`s, as the subgraph specification requires. A representation that doesn't now resolves to `null` with an error, and `__resolveReference` isn't called for it. Previously, `__resolveReference` received the incomplete representation. Requests from the router always include a key, but tests or other clients that call `_entities` directly may need to add one.
