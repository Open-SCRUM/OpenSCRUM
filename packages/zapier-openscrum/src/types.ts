/**
 * Zero-dependency TypeScript contracts compatible with `zapier-platform-core`
 * (v15+). Zapier's runtime supplies `z` and `bundle` when executing triggers,
 * searches, and creates.
 */

export interface AuthData {
  baseUrl?: string;
  apiToken?: string;
}

export interface HttpRequestOptions {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  params?: Record<string, string>;
  body?: unknown;
  json?: unknown;
  skipThrowForStatus?: boolean;
}

export interface HttpResponse<T = unknown> {
  status: number;
  headers: Record<string, string | undefined>;
  content: string;
  json: T;
  request?: HttpRequestOptions;
  throwForStatus?: () => void;
}

export interface ZapierErrors {
  Error: new (message: string, code?: string, status?: number) => Error;
  RefreshAuthError?: new (message?: string) => Error;
  HaltedError?: new (message?: string) => Error;
}

export interface ZObject {
  request<T = unknown>(options: HttpRequestOptions): Promise<HttpResponse<T>>;
  console: Pick<Console, 'log' | 'warn' | 'error'>;
  errors: ZapierErrors;
}

export interface RawWebhookRequest {
  headers?: Record<string, string | string[] | undefined>;
  content?: string;
  body?: unknown;
}

export interface Bundle<InputData = Record<string, unknown>> {
  authData: AuthData;
  inputData: InputData;
  cleanedRequest?: Record<string, unknown>;
  rawRequest?: RawWebhookRequest;
  targetUrl?: string;
  meta?: Record<string, unknown>;
}

export interface Field {
  key: string;
  label: string;
  type?: 'string' | 'text' | 'integer' | 'number' | 'boolean' | 'datetime' | 'password' | 'copy';
  required?: boolean;
  default?: string;
  helpText?: string;
  placeholder?: string;
  choices?: Record<string, string> | string[];
  list?: boolean;
}

export interface OutputField {
  key: string;
  label: string;
  type?: 'string' | 'text' | 'integer' | 'number' | 'boolean' | 'datetime';
}

export type BeforeRequestMiddleware = (
  request: HttpRequestOptions,
  z: ZObject,
  bundle: Bundle,
) => HttpRequestOptions | Promise<HttpRequestOptions>;

export type AfterResponseMiddleware = (
  response: HttpResponse,
  z: ZObject,
  bundle: Bundle,
) => HttpResponse | Promise<HttpResponse>;

export interface Authentication {
  type: 'custom';
  fields: Field[];
  test: (z: ZObject, bundle: Bundle) => Promise<unknown>;
  connectionLabel: string | ((z: ZObject, bundle: Bundle) => string);
}

export interface Trigger<InputData = Record<string, unknown>> {
  key: string;
  noun: string;
  display: {
    label: string;
    description: string;
    important?: boolean;
    directions?: string;
  };
  operation: {
    type?: 'hook' | 'polling';
    inputFields?: Field[];
    perform: (z: ZObject, bundle: Bundle<InputData>) => Promise<Record<string, unknown>[]> | Record<string, unknown>[];
    performList?: (z: ZObject, bundle: Bundle<InputData>) => Promise<Record<string, unknown>[]> | Record<string, unknown>[];
    sample: Record<string, unknown>;
    outputFields?: OutputField[];
  };
}

export interface Create<InputData = Record<string, unknown>> {
  key: string;
  noun: string;
  display: {
    label: string;
    description: string;
    important?: boolean;
  };
  operation: {
    inputFields: Field[];
    perform: (z: ZObject, bundle: Bundle<InputData>) => Promise<Record<string, unknown>>;
    sample: Record<string, unknown>;
    outputFields?: OutputField[];
  };
}

export interface Search<InputData = Record<string, unknown>> {
  key: string;
  noun: string;
  display: {
    label: string;
    description: string;
    important?: boolean;
  };
  operation: {
    inputFields: Field[];
    perform: (z: ZObject, bundle: Bundle<InputData>) => Promise<Record<string, unknown>[]>;
    sample: Record<string, unknown>;
    outputFields?: OutputField[];
  };
}

export interface ZapierApp {
  version: string;
  platformVersion: string;
  authentication: Authentication;
  beforeRequest: BeforeRequestMiddleware[];
  afterResponse: AfterResponseMiddleware[];
  triggers: Record<string, Trigger<any>>;
  creates: Record<string, Create<any>>;
  searches: Record<string, Search<any>>;
}
