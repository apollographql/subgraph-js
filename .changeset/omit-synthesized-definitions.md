---
'@apollo/subgraph': patch
---

Leave the empty definitions synthesized for types that are only extended out of `_service { sdl }`. Since 2.15.0, a subgraph with `extend type Product` and no `type Product` also published an empty `type Product`, so it appeared to define a type it only extends.

This also hid composition's `EXTENSION_WITH_NO_BASE` error. If no subgraph defines a type that your subgraphs extend, composition will report that error again, as it did before 2.15.0. To fix it, define the type in one of the subgraphs.
