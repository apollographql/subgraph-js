---
'@apollo/subgraph': patch
---

Leave a type out of the `_Entity` union when all of its `@key`s set `resolvable: false`, as the subgraph specification requires. A schema with no other entities no longer gets an `_entities` field.
