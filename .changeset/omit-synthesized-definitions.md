---
'@apollo/subgraph': patch
---

Leave the empty definitions synthesized for types that are only extended out of `_service { sdl }`. Since 2.15.0, a subgraph with `extend type Product` and no `type Product` also published an empty `type Product`, so it appeared to define a type it only extends.

This made composition fail for some valid Federation 1 subgraphs, with `INVALID_FIELD_SHARING` on composition 2.14 and earlier, or `There can be only one type named ...` on Federation 1 composition.

It also hid composition's `EXTENSION_WITH_NO_BASE` error. If no subgraph defines a type that your subgraphs extend, composition will report that error again, as it did before 2.15.0. To fix it, define the type in one of the subgraphs.

Root types and scalars are the exceptions, and still get a definition when they are only extended:

- Root types, such as `extend type Query`, so that graphql-js can build the SDL. This does not affect composition.
- Scalars, such as `extend scalar Date @specifiedBy(...)`, so that they compose without a separate `scalar Date`.
