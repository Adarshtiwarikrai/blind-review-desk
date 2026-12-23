/**
 * Checks answers of the mock API against docs/openapi.json, the document the backend generates
 * from its own routes (and that `make check` keeps current).
 *
 * `src/test/setup.ts` runs every mocked response of every test through `contractViolation`, so
 * a mock that drifts from the backend fails the test that used it. Response schemas are
 * treated as closed: a field the backend does not declare is a violation too, because a page
 * must never come to depend on something only the mock sends.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020';

type Json = Record<string, unknown>;

interface Operation {
  responses?: Record<string, { content?: Record<string, { schema?: Json }> }>;
}

interface OpenApi {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Json> };
}

// Vitest runs from the frontend directory, in Docker (where ./docs is mounted at /docs) and in
// CI alike, so the document is always one level up.
const documentPath = resolve(process.cwd(), '../docs/openapi.json');
const openapi = JSON.parse(readFileSync(documentPath, 'utf8')) as OpenApi;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A copy of a schema in which every object that lists its properties allows no others. */
function closed<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(closed) as T;
  if (!isRecord(schema)) return schema;
  const copy: Json = {};
  for (const [key, value] of Object.entries(schema)) {
    // The values under `properties` are schemas; its keys are field names, not keywords.
    copy[key] =
      key === 'properties' && isRecord(value)
        ? Object.fromEntries(Object.entries(value).map(([name, child]) => [name, closed(child)]))
        : closed(value);
  }
  if (isRecord(copy.properties) && !('additionalProperties' in copy)) {
    copy.additionalProperties = false;
  }
  return copy as T;
}

const components = closed(openapi.components);

const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
const validators = new Map<string, ValidateFunction>();

function validatorFor(key: string, schema: Json): ValidateFunction {
  let validate = validators.get(key);
  if (!validate) {
    // `#/components/...` references resolve against the root of the schema being compiled.
    validate = ajv.compile({ ...closed(schema), components });
    validators.set(key, validate);
  }
  return validate;
}

const templates = Object.keys(openapi.paths).map((template) => ({
  template,
  pattern: new RegExp(`^${template.replace(/\{[^}]+\}/g, '[^/]+')}$`),
}));

/** The OpenAPI path template a URL path belongs to, for example `/api/v1/projects/{pid}`. */
export function templateOf(pathname: string): string | undefined {
  return templates.find(({ pattern }) => pattern.test(pathname))?.template;
}

/** Every `METHOD /path/template` the backend serves. */
export function documentedOperations(): string[] {
  return Object.entries(openapi.paths).flatMap(([template, operations]) =>
    Object.keys(operations).map((method) => `${method.toUpperCase()} ${template}`),
  );
}

export interface Answer {
  method: string;
  pathname: string;
  status: number;
  /** The parsed JSON body, or `undefined` when the response has none. */
  body: unknown;
}

/**
 * Why `answer` is not something the backend could have sent, or `null` when it conforms.
 * Requests to paths the backend does not serve are none of this check's business.
 */
export function contractViolation({ method, pathname, status, body }: Answer): string | null {
  const template = templateOf(pathname);
  const operation = template ? openapi.paths[template]?.[method.toLowerCase()] : undefined;
  if (!template || !operation) return null;
  const where = `${method} ${template} -> ${status}`;

  const documented = operation.responses?.[String(status)];
  if (!documented) {
    // A 5xx may come from anything between the browser and the API (a proxy, a crashed worker)
    // and need not even be JSON; the client has to cope with all of it, so tests may fake any.
    return status >= 500 ? null : `${where}: the backend never answers this status here`;
  }

  const schema = documented.content?.['application/json']?.schema;
  if (!schema) return body === undefined ? null : `${where}: the backend sends no body`;
  const validate = validatorFor(`${method} ${template} ${status}`, schema);
  return validate(body)
    ? null
    : `${where}: ${ajv.errorsText(validate.errors, { dataVar: 'body' })}`;
}

// --- The guard `src/test/setup.ts` installs ---------------------------------------------------

const pendingChecks: Promise<void>[] = [];
const violations: string[] = [];
let exempt = false;

/**
 * Call at the start of a test whose subject is an answer the backend would never give, such as
 * the API client's handling of a body that is not the envelope. Lasts for that test only.
 */
export function allowOffContractAnswers(): void {
  exempt = true;
}

/** Check one mocked response; its verdict is collected by `takeContractViolations`. */
export function checkMockedResponse(request: Request, response: Response): void {
  const check = async () => {
    const text = await response.clone().text();
    let body: unknown;
    try {
      body = text === '' ? undefined : (JSON.parse(text) as unknown);
    } catch {
      body = text;
    }
    const violation = contractViolation({
      method: request.method,
      pathname: new URL(request.url).pathname,
      status: response.status,
      body,
    });
    if (violation !== null) violations.push(violation);
  };
  pendingChecks.push(check());
}

/** The violations of the test that just ended; resets the guard for the next one. */
export async function takeContractViolations(): Promise<string[]> {
  await Promise.all(pendingChecks.splice(0));
  const found = exempt ? [] : [...violations];
  violations.length = 0;
  exempt = false;
  return found;
}
