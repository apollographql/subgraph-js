---
'@apollo/subgraph': patch
---

Fix `buildSubgraphSchema` throwing `Query root type must be provided.` when the type definitions declare a `schema` block without a `query` operation, such as `schema { mutation: Mutation }` in a mutation-only subgraph. The synthesized `Query` root, which holds `_service` and, when the subgraph has entities, `_entities`, is now added to the schema definition as `query: Query`. ([#32](https://github.com/apollographql/subgraph-js/issues/32))
