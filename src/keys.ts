/**
 * Entity `@key`s, and whether a representation carries one of them.
 */
import {
  DirectiveNode,
  DocumentNode,
  Kind,
  SelectionSetNode,
  parse,
} from 'graphql';

export interface EntityKey {
  /** The field set as the schema wrote it. */
  fields: string;
  selectionSet: SelectionSetNode;
}

/**
 * Parses a key's field set. Returns undefined for one that is not valid, which
 * is composition's job to report.
 */
function parseKey(directive: DirectiveNode): EntityKey | undefined {
  const value = directive.arguments?.find(
    (argument) => argument.name.value === 'fields',
  )?.value;
  if (value?.kind !== Kind.STRING) return undefined;
  try {
    const [operation] = parse(`{ ${value.value} }`).definitions;
    return operation.kind === Kind.OPERATION_DEFINITION
      ? { fields: value.value, selectionSet: operation.selectionSet }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The keys that can identify each entity: its own, plus those of the interfaces
 * it implements. Leaves out a type if any of its keys is not valid, since we
 * could reject a representation that uses that key.
 */
export function findEntityKeys(
  document: DocumentNode,
  keyDirectiveName: string,
): Map<string, EntityKey[]> {
  const directives = new Map<string, DirectiveNode[]>();
  const interfaces = new Map<string, Set<string>>();

  for (const definition of document.definitions) {
    switch (definition.kind) {
      case Kind.INTERFACE_TYPE_DEFINITION:
      case Kind.INTERFACE_TYPE_EXTENSION:
      case Kind.OBJECT_TYPE_DEFINITION:
      case Kind.OBJECT_TYPE_EXTENSION: {
        const name = definition.name.value;
        directives.set(name, [
          ...(directives.get(name) ?? []),
          ...(definition.directives ?? []).filter(
            (directive) => directive.name.value === keyDirectiveName,
          ),
        ]);
        interfaces.set(
          name,
          new Set([
            ...(interfaces.get(name) ?? []),
            ...(definition.interfaces ?? []).map((node) => node.name.value),
          ]),
        );
        break;
      }
      default:
        break;
    }
  }

  const entityKeys = new Map<string, EntityKey[]>();
  for (const [name, implemented] of interfaces) {
    const keys = [name, ...implemented]
      .flatMap((type) => directives.get(type) ?? [])
      .map(parseKey);
    const validKeys = keys.filter((key) => key !== undefined);
    if (validKeys.length > 0 && validKeys.length === keys.length) {
      entityKeys.set(name, validKeys);
    }
  }
  return entityKeys;
}

/**
 * Whether `value` has every field that `selectionSet` selects. A null field
 * counts, since a key field can be nullable.
 */
export function hasSelectedFields(
  value: unknown,
  selectionSet: SelectionSetNode,
): boolean {
  if (value === null) return true;
  if (Array.isArray(value)) {
    return value.every((item) => hasSelectedFields(item, selectionSet));
  }
  if (typeof value !== 'object') return false;

  const object = value as Record<string, unknown>;
  return selectionSet.selections.every((selection) => {
    // Which fragments apply depends on the runtime type of the nested object,
    // so only plain fields are required.
    if (selection.kind !== Kind.FIELD) return true;
    const field = object[selection.name.value];
    if (field === undefined) return false;
    return (
      !selection.selectionSet ||
      hasSelectedFields(field, selection.selectionSet)
    );
  });
}
