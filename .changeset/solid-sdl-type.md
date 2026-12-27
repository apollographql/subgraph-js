---
'@apollo/subgraph': patch
---

Declare `_Service.sdl` as `String!` in Federation 2 schemas, as the subgraph specification requires. Federation 1 schemas keep `String`.
