import {
  GraphQLObjectType,
  GraphQLUnionType,
  buildSchema,
  graphql,
  parse,
} from 'graphql';
import gql from 'graphql-tag';
import { buildSubgraphSchema } from '../buildSubgraphSchema';
import {
  MultipleFederationLinksError,
  UnsupportedFederationVersionError,
  UnsupportedLinkImportError,
} from '../errors';

const fed2 = (
  version = 'v2.9',
  imports = '"@key", "@shareable", "@external", "@requires", "@provides", "@interfaceObject"',
) => `
  extend schema @link(url: "https://specs.apollo.dev/federation/${version}", import: [${imports}])
`;

function serviceSdl(schema: Parameters<typeof graphql>[0]['schema']) {
  return graphql({ schema, source: '{ _service { sdl } }' }).then((result) => {
    expect(result.errors).toBeUndefined();
    return (result.data as any)._service.sdl as string;
  });
}

describe('federation machinery', () => {
  it('adds _service to the query root', async () => {
    const schema = buildSubgraphSchema(
      parse(`${fed2()} type Query { hello: String }`),
    );

    const query = schema.getQueryType()!;
    expect(Object.keys(query.getFields())).toEqual(['hello', '_service']);
    await expect(serviceSdl(schema)).resolves.toContain('type Query');
  });

  it('creates a query root when the schema has none', () => {
    const schema = buildSubgraphSchema(
      parse(`${fed2()} type Product @key(fields: "id") { id: ID! }`),
    );

    expect(Object.keys(schema.getQueryType()!.getFields())).toEqual([
      '_entities',
      '_service',
    ]);
  });

  it('adds the query root to a schema definition that has none', async () => {
    const schema = buildSubgraphSchema(
      parse(`
        ${fed2()}
        schema { mutation: Mutation }
        type Mutation { x: Boolean }
        type Product @key(fields: "id") { id: ID! }
      `),
    );

    expect(schema.getMutationType()!.name).toBe('Mutation');
    expect(Object.keys(schema.getQueryType()!.getFields())).toEqual([
      '_entities',
      '_service',
    ]);
    expect(await serviceSdl(schema)).toContain('query: Query');
  });

  it('honours a renamed query root', () => {
    const schema = buildSubgraphSchema(
      parse(`
        ${fed2()}
        schema { query: RootQuery }
        type RootQuery { hello: String }
      `),
    );

    const query = schema.getQueryType()!;
    expect(query.name).toBe('RootQuery');
    expect(Object.keys(query.getFields())).toContain('_service');
  });

  it('omits _entities and _Entity when the schema has no entities', () => {
    const schema = buildSubgraphSchema(
      parse(`${fed2()} type Query { hello: String }`),
    );

    expect(schema.getQueryType()!.getFields()['_entities']).toBeUndefined();
    expect(schema.getType('_Entity')).toBeUndefined();
    expect(schema.getType('_Any')).toBeUndefined();
  });

  it('includes every keyed object type in _Entity', () => {
    const schema = buildSubgraphSchema(
      parse(`
        ${fed2()}
        type Query { hello: String }
        type Product @key(fields: "id") { id: ID! }
        type Review @key(fields: "id") @key(fields: "body") { id: ID! body: String }
        type Unkeyed { id: ID! }
      `),
    );

    const entity = schema.getType('_Entity') as GraphQLUnionType;
    expect(entity.getTypes().map((type) => type.name)).toEqual([
      'Product',
      'Review',
    ]);
  });

  it('treats implementations of a keyed interface as entities', () => {
    const schema = buildSubgraphSchema(
      parse(`
        ${fed2()}
        type Query { hello: String }
        interface Media @key(fields: "id") { id: ID! }
        type Book implements Media { id: ID! title: String }
      `),
    );

    const entity = schema.getType('_Entity') as GraphQLUnionType;
    expect(entity.getTypes().map((type) => type.name)).toEqual(['Book']);
  });
});

describe('entity resolution', () => {
  const typeDefs = gql`
    extend schema
      @link(url: "https://specs.apollo.dev/federation/v2.9", import: ["@key"])

    type Query {
      hello: String
    }

    type Product @key(fields: "id") {
      id: ID!
      name: String
    }
  `;

  const entitiesQuery = `
    query ($representations: [_Any!]!) {
      _entities(representations: $representations) {
        ... on Product { id name }
      }
    }
  `;

  it('resolves references through __resolveReference', async () => {
    const schema = buildSubgraphSchema([
      {
        typeDefs,
        resolvers: {
          Product: {
            __resolveReference(reference: { id: string }) {
              return { id: reference.id, name: `Product ${reference.id}` };
            },
          },
        },
      },
    ]);

    const result = await graphql({
      schema,
      source: entitiesQuery,
      variableValues: {
        representations: [{ __typename: 'Product', id: '1' }],
      },
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      _entities: [{ id: '1', name: 'Product 1' }],
    });
  });

  it('passes the representation through when no __resolveReference exists', async () => {
    const schema = buildSubgraphSchema(typeDefs);

    const result = await graphql({
      schema,
      source: entitiesQuery,
      variableValues: {
        representations: [{ __typename: 'Product', id: '1', name: 'Given' }],
      },
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ _entities: [{ id: '1', name: 'Given' }] });
  });

  it('errors for a representation of an unknown type', async () => {
    const schema = buildSubgraphSchema(typeDefs);

    const result = await graphql({
      schema,
      source: entitiesQuery,
      variableValues: { representations: [{ __typename: 'Nope', id: '1' }] },
    });

    expect(result.errors?.[0].message).toMatch(
      /tried to load an entity for type "Nope"/,
    );
  });

  it('errors for each representation without its key fields', async () => {
    const __resolveReference = jest.fn((reference) => reference);
    const schema = buildSubgraphSchema([
      { typeDefs, resolvers: { Product: { __resolveReference } } },
    ]);

    const result = await graphql({
      schema,
      source: entitiesQuery,
      variableValues: {
        representations: [
          { __typename: 'Product', id: '1' },
          { __typename: 'Product', name: 'No id' },
          { __typename: 'Product', id: '3' },
        ],
      },
    });

    expect(result.data).toEqual({
      _entities: [{ id: '1', name: null }, null, { id: '3', name: null }],
    });
    expect(result.errors).toHaveLength(1);
    expect(result.errors?.[0].path).toEqual(['_entities', 1]);
    expect(result.errors?.[0].message).toBe(
      'The representation of type "Product" must include all fields of at least one of its keys: "id"',
    );
    expect(__resolveReference).toHaveBeenCalledTimes(2);
  });

  describe('key fields', () => {
    async function errorCount(typeDefs: string, representation: object) {
      const result = await graphql({
        schema: buildSubgraphSchema(parse(typeDefs)),
        source: `
          query ($representations: [_Any!]!) {
            _entities(representations: $representations) { __typename }
          }
        `,
        variableValues: { representations: [representation] },
      });
      return result.errors?.length ?? 0;
    }

    it.each([
      [{ sku: '1', brand: { id: '2' } }, 0],
      [{ upc: '3' }, 0],
      [{ upc: null }, 0],
      [{ sku: '1' }, 1],
      [{ sku: '1', brand: {} }, 1],
      [{ sku: '1', brand: null }, 0],
    ])('checks multiple and nested keys: %j', async (fields, errors) => {
      const typeDefs = `
        ${fed2()}
        type Product @key(fields: "sku brand { id }") @key(fields: "upc") {
          sku: ID!
          brand: Brand
          upc: ID
        }
        type Brand { id: ID! }
      `;
      await expect(
        errorCount(typeDefs, { __typename: 'Product', ...fields }),
      ).resolves.toBe(errors);
    });

    it.each([
      [{ parts: [{ id: '1' }, { id: '2' }] }, 0],
      [{ parts: [] }, 0],
      [{ parts: [{ id: '1' }, {}] }, 1],
    ])('checks every item of a list: %j', async (fields, errors) => {
      const typeDefs = `
        ${fed2()}
        type Kit @key(fields: "parts { id }") { parts: [Part!]! }
        type Part { id: ID! }
      `;
      await expect(
        errorCount(typeDefs, { __typename: 'Kit', ...fields }),
      ).resolves.toBe(errors);
    });

    it.each([
      ['Book', { id: '1' }, 0],
      ['Book', { isbn: '2' }, 0],
      ['Book', { title: 'Dune' }, 1],
    ])(
      'uses the keys of %s and its interfaces: %j',
      async (__typename, fields, errors) => {
        const typeDefs = `
          ${fed2()}
          interface Media @key(fields: "id") { id: ID! }
          type Book implements Media { id: ID! isbn: ID title: String }
          extend type Book @key(fields: "isbn")
        `;
        await expect(
          errorCount(typeDefs, { __typename, ...fields }),
        ).resolves.toBe(errors);
      },
    );

    it('follows a renamed @key', async () => {
      const typeDefs = `
        extend schema @link(
          url: "https://specs.apollo.dev/federation/v2.9",
          import: [{ name: "@key", as: "@primaryKey" }]
        )
        type Product @primaryKey(fields: "id") { id: ID! }
      `;
      await expect(
        errorCount(typeDefs, { __typename: 'Product' }),
      ).resolves.toBe(1);
    });

    it('leaves a field set that does not parse to composition', async () => {
      const typeDefs = `
        ${fed2()}
        type Product @key(fields: "id {") { id: ID! }
      `;
      await expect(
        errorCount(typeDefs, { __typename: 'Product' }),
      ).resolves.toBe(0);
    });
  });

  it('resolves interface entities to their runtime type', async () => {
    const schema = buildSubgraphSchema([
      {
        typeDefs: gql`
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.9"
              import: ["@key"]
            )

          type Query {
            hello: String
          }

          interface Media @key(fields: "id") {
            id: ID!
          }

          type Book implements Media {
            id: ID!
            title: String
          }
        `,
        resolvers: {
          Media: {
            __resolveReference(reference: { id: string }) {
              return { __typename: 'Book', id: reference.id, title: 'Dune' };
            },
          },
        },
      },
    ]);

    const result = await graphql({
      schema,
      source: `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on Book { id title }
          }
        }
      `,
      variableValues: { representations: [{ __typename: 'Media', id: '1' }] },
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ _entities: [{ id: '1', title: 'Dune' }] });
  });
});

describe('resolvers', () => {
  it('applies resolvers from every module', async () => {
    const schema = buildSubgraphSchema([
      {
        typeDefs: gql`
          ${fed2()}
          type Query {
            hello: String
          }
        `,
        resolvers: { Query: { hello: () => 'hi' } },
      },
      {
        typeDefs: gql`
          extend type Query {
            goodbye: String
          }
        `,
        resolvers: { Query: { goodbye: () => 'bye' } },
      },
    ]);

    const result = await graphql({ schema, source: '{ hello goodbye }' });
    expect(result.data).toEqual({ hello: 'hi', goodbye: 'bye' });
  });
});

describe('@link', () => {
  it('namespaces definitions that are not imported', () => {
    const schema = buildSubgraphSchema(
      parse(
        `${fed2('v2.9', '"@key"')} type Product @key(fields: "id") { id: ID! }`,
      ),
    );

    expect(schema.getDirective('key')).toBeDefined();
    expect(schema.getDirective('shareable')).toBeUndefined();
    expect(schema.getDirective('federation__shareable')).toBeDefined();
    expect(schema.getType('federation__FieldSet')).toBeDefined();
    expect(schema.getType('link__Purpose')).toBeDefined();
  });

  it('supports renamed imports', () => {
    const schema = buildSubgraphSchema(
      parse(`
        extend schema @link(
          url: "https://specs.apollo.dev/federation/v2.9",
          import: [{ name: "@key", as: "@primaryKey" }]
        )
        type Product @primaryKey(fields: "id") { id: ID! }
      `),
    );

    expect(schema.getDirective('primaryKey')).toBeDefined();
    expect(schema.getDirective('key')).toBeUndefined();
    // Entity detection follows the local name.
    expect(
      (schema.getType('_Entity') as GraphQLUnionType).getTypes(),
    ).toHaveLength(1);
  });

  it('only defines directives available in the linked version', () => {
    const older = buildSubgraphSchema(
      parse(`${fed2('v2.5', '"@key"')} type Query { hello: String }`),
    );
    expect(older.getDirective('federation__cost')).toBeUndefined();
    expect(older.getDirective('federation__cacheTag')).toBeUndefined();

    const newer = buildSubgraphSchema(
      parse(`${fed2('v2.12', '"@key"')} type Query { hello: String }`),
    );
    expect(newer.getDirective('federation__cost')).toBeDefined();
    expect(newer.getDirective('federation__cacheTag')).toBeDefined();
  });

  it('tracks per-version changes to a directive', () => {
    const before = buildSubgraphSchema(
      parse(`${fed2('v2.6', '"@override"')} type Query { hello: String }`),
    );
    expect(
      before.getDirective('override')!.args.map((arg) => arg.name),
    ).toEqual(['from']);

    const after = buildSubgraphSchema(
      parse(`${fed2('v2.7', '"@override"')} type Query { hello: String }`),
    );
    expect(after.getDirective('override')!.args.map((arg) => arg.name)).toEqual(
      ['from', 'label'],
    );
  });

  it('leaves user-provided definitions alone', () => {
    const schema = buildSubgraphSchema(
      parse(`
        ${fed2('v2.9', '"@key"')}
        directive @key(fields: String!) repeatable on OBJECT
        type Product @key(fields: "id") { id: ID! }
      `),
    );

    expect(schema.getDirective('key')!.args[0].type.toString()).toBe('String!');
  });

  it('rejects an unknown federation version', () => {
    expect(() =>
      buildSubgraphSchema(
        parse(`${fed2('v3.0')} type Query { hello: String }`),
      ),
    ).toThrow(UnsupportedFederationVersionError);
  });

  it('rejects a federation @link url with a trailing slash', () => {
    expect(() =>
      buildSubgraphSchema(
        parse(`${fed2('v2.9/')} type Query { hello: String }`),
      ),
    ).toThrow(UnsupportedFederationVersionError);
  });

  it('treats a url with extra path segments under federation as a custom specification', () => {
    const schema = buildSubgraphSchema(
      parse(`
        ${fed2('v2.9', '"@key"')}
        extend schema @link(url: "https://specs.apollo.dev/federation/extra/v1.0", import: ["@foo"])
        directive @foo on FIELD_DEFINITION
        type Product @key(fields: "id") { id: ID! name: String @foo }
      `),
    );

    expect(schema.getDirective('key')).toBeDefined();
    expect(
      (schema.getType('_Entity') as GraphQLUnionType).getTypes(),
    ).toHaveLength(1);
  });

  it('rejects an import the linked version does not define', () => {
    expect(() =>
      buildSubgraphSchema(
        parse(
          `${fed2('v2.5', '"@key", "@cost"')} type Query { hello: String }`,
        ),
      ),
    ).toThrow(UnsupportedLinkImportError);
  });

  it('rejects more than one federation @link', () => {
    expect(() =>
      buildSubgraphSchema(
        parse(`
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.9")
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.5")
          type Query { hello: String }
        `),
      ),
    ).toThrow(MultipleFederationLinksError);
  });

  it('namespaces federation definitions under the @link alias', () => {
    const schema = buildSubgraphSchema(
      parse(`
        extend schema @link(url: "https://specs.apollo.dev/federation/v2.9", as: "fed")
        type Product @fed__key(fields: "id") { id: ID! }
      `),
    );

    expect(schema.getDirective('fed__key')).toBeDefined();
    expect(schema.getDirective('federation__key')).toBeUndefined();
    expect(schema.getType('fed__FieldSet')).toBeDefined();
    expect(
      (schema.getType('_Entity') as GraphQLUnionType).getTypes(),
    ).toHaveLength(1);
  });

  it('names link specification types after the link spec imports', () => {
    const schema = buildSubgraphSchema(
      parse(`
        schema @link(url: "https://specs.apollo.dev/link/v1.0", import: ["Import", { name: "Purpose", as: "LinkPurpose" }]) {
          query: Query
        }
        extend schema @link(url: "https://specs.apollo.dev/federation/v2.9", import: ["@key"])
        type Query { hello: String }
      `),
    );

    expect(schema.getType('Import')).toBeDefined();
    expect(schema.getType('LinkPurpose')).toBeDefined();
    expect(schema.getType('link__Import')).toBeUndefined();
    expect(schema.getType('link__Purpose')).toBeUndefined();
    expect(
      schema
        .getDirective('link')!
        .args.map((arg) => `${arg.name}: ${arg.type}`),
    ).toEqual([
      'url: String',
      'as: String',
      'for: LinkPurpose',
      'import: [Import]',
    ]);
  });

  it('namespaces link specification types that are not imported', () => {
    const schema = buildSubgraphSchema(
      parse(`
        schema @link(url: "https://specs.apollo.dev/link/v1.0") { query: Query }
        extend schema @link(url: "https://specs.apollo.dev/federation/v2.9", import: ["@key"])
        type Query { hello: String }
      `),
    );

    expect(schema.getType('link__Import')).toBeDefined();
    expect(schema.getType('link__Purpose')).toBeDefined();
  });

  it('rejects an import the link specification does not define', () => {
    expect(() =>
      buildSubgraphSchema(
        parse(`
          schema @link(url: "https://specs.apollo.dev/link/v1.0", import: ["FieldSet"]) { query: Query }
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.9")
          type Query { hello: String }
        `),
      ),
    ).toThrow(
      'Cannot import "FieldSet": it is not part of the link specification v1.0.',
    );
  });

  it('names link specification types after the link spec imports without a federation link', () => {
    const schema = buildSubgraphSchema(
      parse(`
        extend schema @link(url: "https://specs.apollo.dev/link/v1.0", import: [{ name: "Purpose", as: "LinkPurpose" }])
        type Query { hello: String }
      `),
    );

    expect(schema.getType('LinkPurpose')).toBeDefined();
    expect(schema.getType('link__Purpose')).toBeUndefined();
    expect(
      schema
        .getDirective('link')!
        .args.find((arg) => arg.name === 'for')!
        .type.toString(),
    ).toBe('LinkPurpose');
  });

  it('rejects an import the link specification does not define without a federation link', () => {
    expect(() =>
      buildSubgraphSchema(
        parse(`
          extend schema @link(url: "https://specs.apollo.dev/link/v1.0", import: ["FieldSet"])
          type Query { hello: String }
        `),
      ),
    ).toThrow(
      'Cannot import "FieldSet": it is not part of the link specification v1.0.',
    );
  });

  it('defines @link for a schema that only links a custom specification', () => {
    const schema = buildSubgraphSchema(
      parse(`
        extend schema @link(url: "https://myspecs.dev/custom/v1.0", import: ["@custom"])
        directive @custom on OBJECT
        type Query { hello: String }
      `),
    );

    expect(schema.getDirective('link')).toBeDefined();
  });
});

describe('Federation 1', () => {
  const fed1Schema = () =>
    buildSubgraphSchema(
      parse(`
        type Query { hello: String }
        type Product @key(fields: "id") { id: ID! sku: String @external }
        extend type Review @key(fields: "id") { id: ID! }
      `),
    );

  it('defines the Federation 1 directives when there is no @link', () => {
    const schema = fed1Schema();

    expect(schema.getDirective('key')).toBeDefined();
    expect(schema.getDirective('external')).toBeDefined();
    expect(schema.getType('_FieldSet')).toBeDefined();
    expect(schema.getDirective('link')).toBeUndefined();
    // `resolvable` arrived with Federation 2.
    expect(schema.getDirective('key')!.args.map((arg) => arg.name)).toEqual([
      'fields',
    ]);
  });

  it('supports extending a type owned by another subgraph', () => {
    const review = fed1Schema().getType('Review') as GraphQLObjectType;
    expect(Object.keys(review.getFields())).toEqual(['id']);
    expect(
      (fed1Schema().getType('_Entity') as GraphQLUnionType).getTypes(),
    ).toHaveLength(2);
  });

  it('holds federation definitions back from _service { sdl }', async () => {
    const sdl = await serviceSdl(fed1Schema());

    expect(sdl).not.toMatch(/directive @key/);
    expect(sdl).not.toMatch(/scalar _FieldSet/);
    expect(sdl).not.toMatch(/_Entity/);
    expect(sdl).toMatch(/type Product @key\(fields: "id"\)/);
  });
});

describe('types that are only extended', () => {
  const extensions = `
    extend type Query { items: [Item] }
    extend type Item @key(fields: "id") { id: ID! kind: Kind }
    extend interface Node { id: ID! }
    extend union Result = Item
    extend enum Kind { A }
    extend input Filter { kind: Kind }
  `;

  it.each([
    ['Federation 1', extensions],
    ['Federation 2', `${fed2()} ${extensions}`],
    [
      'connectors',
      `${fed2('v2.12')}
      extend schema @link(url: "https://specs.apollo.dev/connect/v0.3", import: ["@connect"])
      ${extensions}`,
    ],
  ])(
    'are not given a definition in _service { sdl } (%s)',
    async (_name, sdl) => {
      const schema = buildSubgraphSchema(parse(sdl));
      expect(schema.getType('Item')).toBeInstanceOf(GraphQLObjectType);

      const published = await serviceSdl(schema);
      for (const name of ['Item', 'Node', 'Result', 'Kind', 'Filter']) {
        expect(published).toMatch(new RegExp(`^extend \\w+ ${name}\\b`, 'm'));
        expect(published).not.toMatch(new RegExp(`^\\w+ ${name}\\b`, 'm'));
      }
    },
  );

  describe.each([
    ['Federation 1', ''],
    ['Federation 2', fed2()],
    [
      'connectors',
      `${fed2('v2.12')}
      extend schema @link(url: "https://specs.apollo.dev/connect/v0.3", import: ["@connect"])`,
    ],
  ])('and are root types or scalars (%s)', (_name, links) => {
    it.each([
      ['Query', 'extend type Query { a: Int }'],
      ['Mutation', 'type Query { a: Int } extend type Mutation { b: Int }'],
      [
        'Subscription',
        'type Query { a: Int } extend type Subscription { b: Int }',
      ],
      ['Root', 'schema { query: Root } extend type Root { a: Int }'],
      [
        'Date',
        'type Query { a: Date } extend scalar Date @specifiedBy(url: "https://example.com/date")',
      ],
      [
        'Changes',
        'extend schema { mutation: Changes } type Query { a: Int } extend type Changes { b: Int }',
      ],
    ])('define %s in _service { sdl }', async (name, typeDefs) => {
      const schema = buildSubgraphSchema(parse(`${links} ${typeDefs}`));

      const published = await serviceSdl(schema);
      expect(published).toMatch(new RegExp(`^(type|scalar) ${name}$`, 'm'));
      expect(() => buildSchema(published)).not.toThrow();
    });
  });

  it('are not root types when the schema definition leaves them out', async () => {
    const schema = buildSubgraphSchema(
      parse(`
        schema { query: Query }
        type Query { a: Int }
        extend type Mutation { b: Int }
      `),
    );

    expect(await serviceSdl(schema)).not.toMatch(/^type Mutation\b/m);
  });

  it('keep an empty definition the schema wrote itself', async () => {
    const schema = buildSubgraphSchema(
      parse(`
        ${fed2()}
        type Query { item: Item }
        type Item
        extend type Item @key(fields: "id") { id: ID! }
      `),
    );

    expect(await serviceSdl(schema)).toMatch(/^type Item$/m);
  });
});

describe('validation', () => {
  it('reports an unknown type', () => {
    expect(() =>
      buildSubgraphSchema(parse(`${fed2()} type Query { product: Product }`)),
    ).toThrow(/Unknown type "Product"/);
  });

  it('reports an unknown directive', () => {
    expect(() =>
      buildSubgraphSchema(
        parse(`${fed2()} type Query @unknown { hello: String }`),
      ),
    ).toThrow(/Unknown directive "@unknown"/);
  });

  it('reports a federation directive used in the wrong place', () => {
    expect(() =>
      buildSubgraphSchema(
        parse(`${fed2()} type Query { hello: String @key(fields: "id") }`),
      ),
    ).toThrow(/Directive "@key" may not be used on FIELD_DEFINITION/);
  });
});
