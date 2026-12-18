import type { Mock } from 'vitest';

/** Standard element type definitions matching the T4 API GET /type/ response */
export const ELEMENT_TYPES = [
  { id: 1, name: 'Plain Text', listType: false },
  { id: 2, name: 'Image', listType: false },
  { id: 3, name: 'HTML', listType: false },
  { id: 4, name: 'File', listType: false },
  { id: 5, name: 'Date', listType: false },
  { id: 6, name: 'Check Box', listType: true },
  { id: 7, name: 'Select Box', listType: true },
  { id: 8, name: 'Multiple Select', listType: true },
  { id: 9, name: 'Radio Button', listType: true },
  { id: 10, name: 'Cascading List', listType: true },
  { id: 11, name: 'Media', listType: false },
  { id: 12, name: 'Decimal Number', listType: false },
  { id: 13, name: 'Whole Number', listType: false },
  { id: 14, name: 'Section/Content Link', listType: false },
  { id: 15, name: 'Multi-select List', listType: true },
  { id: 16, name: 'Content Owner', listType: false },
  { id: 17, name: 'Group Select', listType: false },
  { id: 18, name: 'Keyword Selector', listType: true },
  { id: 19, name: 'Repeater', listType: false },
];

/** The id of the element type with this name in {@link ELEMENT_TYPES}. Throws for a name that isn't there. */
export function elementTypeId(name: string): number {
  const elementType = ELEMENT_TYPES.find((type) => type.name === name);
  if (!elementType) {
    throw new Error(`ELEMENT_TYPES has no element type named "${name}"`);
  }
  return elementType.id;
}

/** Standard HTML editor definitions matching the T4 API GET /htmlEditor response */
export const HTML_EDITORS = [
  { id: 2, name: 'Standard Textarea', minimumAccessLevel: 2 },
  { id: 5, name: 'TinyMCE', minimumAccessLevel: 2 },
];

/**
 * The numeric status codes Terminalfour expects on the wire. Kept separate from
 * `STATUS_CODES` in `src/utils.ts` so a wrong value there fails the tests instead
 * of moving the expectation with it.
 */
export const WIRE_STATUS = { approved: 0, pending: 1, inactive: 2, draft: 3 } as const;

/** A request captured from a mocked `HttpClient.request`. */
export type RecordedCall = { method: string; path: string; body?: Record<string, unknown> };
/** A mocked `HttpClient.request` with a call signature, so its current implementation can be read back and called. */
export type RequestMock = Mock<(options: RecordedCall) => Promise<unknown>>;

/** Returns responses[n], repeating the last entry once the list is exhausted. */
export const nth = <T>(responses: T[], n: number): T => responses[Math.min(n, responses.length - 1)];

/** The recorded calls made to one path. */
export const fetchesOf = (calls: RecordedCall[], path: string) => calls.filter((c) => c.path === path);

/** Resolves after `ms` milliseconds; used to keep a mocked request in flight. */
export const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves with the error `promise` rejects with, and fails the test if it resolves instead. */
export const rejectionOf = (promise: Promise<unknown>): Promise<Error> =>
  promise.then(
    () => {
      throw new Error('Expected the promise to reject, but it resolved');
    },
    (error: Error) => error,
  );
