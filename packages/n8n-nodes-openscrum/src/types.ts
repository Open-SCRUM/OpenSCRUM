/**
 * Lightweight, zero-dependency TypeScript contracts matching the n8n v1
 * community node runtime (`n8n-workflow`). n8n supplies the concrete execution
 * contexts at runtime when loading the compiled package.
 */

export type IDataObject = Record<string, unknown>;

export type NodePropertyType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'options'
  | 'multiOptions'
  | 'collection'
  | 'fixedCollection'
  | 'json'
  | 'notice';

export interface INodePropertyOptions {
  name: string;
  value: string | number | boolean;
  description?: string;
  action?: string;
}

export interface INodeProperties {
  displayName: string;
  name: string;
  type: NodePropertyType;
  default: unknown;
  required?: boolean;
  noDataExpression?: boolean;
  description?: string;
  placeholder?: string;
  hint?: string;
  options?: INodePropertyOptions[];
  typeOptions?: {
    password?: boolean;
    rows?: number;
    minValue?: number;
    maxValue?: number;
    multipleValues?: boolean;
  };
  displayOptions?: {
    show?: Record<string, unknown[]>;
    hide?: Record<string, unknown[]>;
  };
}

export interface IAuthenticateGeneric {
  type: 'generic';
  properties: {
    headers?: Record<string, string>;
    qs?: Record<string, string>;
  };
}

export interface ICredentialTestRequest {
  request: {
    baseURL: string;
    url: string;
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    headers?: Record<string, string>;
  };
}

export interface ICredentialType {
  name: string;
  displayName: string;
  documentationUrl?: string;
  properties: INodeProperties[];
  authenticate?: IAuthenticateGeneric;
  test?: ICredentialTestRequest;
}

export interface IWebhookDescription {
  name: string;
  httpMethod: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD';
  responseMode: 'onReceived' | 'lastNode' | 'responseNode';
  path: string;
}

export interface INodeTypeDescription {
  displayName: string;
  name: string;
  icon?: string;
  group: string[];
  version: number;
  subtitle?: string;
  description: string;
  defaults: { name: string };
  inputs: string[];
  outputs: string[];
  credentials?: Array<{ name: string; required?: boolean }>;
  webhooks?: IWebhookDescription[];
  properties: INodeProperties[];
}

export interface INodeExecutionData {
  json: IDataObject;
  pairedItem?: { item: number } | Array<{ item: number }>;
}

export interface IWebhookRequest {
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  rawBody?: Buffer | string;
}

export interface IWebhookResponse {
  status(code: number): IWebhookResponse;
  json(payload: unknown): void;
  send(payload?: unknown): void;
}

export interface IWebhookResponseData {
  workflowData?: INodeExecutionData[][];
  webhookResponse?: unknown;
  noWebhookResponse?: boolean;
}

export interface INode {
  name: string;
  type: string;
}

export interface IExecuteFunctions {
  getInputData(): INodeExecutionData[];
  getNodeParameter(name: string, itemIndex: number, fallbackValue?: unknown): unknown;
  getCredentials(type: string): Promise<IDataObject>;
  continueOnFail(): boolean;
  getNode(): INode;
}

export interface IWebhookFunctions {
  getNodeParameter(name: string, fallbackValue?: unknown): unknown;
  getHeaderData(): Record<string, string | string[] | undefined>;
  getBodyData(): IDataObject;
  getRequestObject(): IWebhookRequest;
  getResponseObject(): IWebhookResponse;
  helpers: {
    returnJsonArray(items: IDataObject | IDataObject[]): INodeExecutionData[];
  };
}

export interface INodeType {
  description: INodeTypeDescription;
  execute?(this: IExecuteFunctions): Promise<INodeExecutionData[][]>;
  webhook?(this: IWebhookFunctions): Promise<IWebhookResponseData>;
}
