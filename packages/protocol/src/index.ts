import { Ajv, type ValidateFunction } from 'ajv';
import { PhonePilotError, type ErrorBody } from './errors.js';
import messageSchema from './schemas/message.schema.json' with { type: 'json' };
import phoneFile from './schemas/phone.json' with { type: 'json' };
import toolsFile from './schemas/tools.json' with { type: 'json' };

export * from './errors.js';
export { messageSchema };

export const PROTOCOL_VERSION = 1;
export const MAX_TIMEOUT_MS = 300_000;

export type ToolName = keyof typeof toolsFile.tools;
export type ToolCategory = 'read' | 'act' | 'sensitive';
export type JsonObject = Record<string, unknown>;

export interface ToolDefinition {
  category: ToolCategory;
  description: string;
  /** JSON Schema for the parameters. */
  params: JsonObject;
  /** JSON Schema for the result. */
  result: JsonObject;
}

export const TOOLS = toolsFile.tools as unknown as Readonly<Record<ToolName, ToolDefinition>>;
export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];

export interface RequestMessage {
  v: 1;
  type: 'request';
  id: string;
  method: string;
  params: JsonObject;
  timeoutMs: number;
}
export type ResponseMessage =
  | { v: 1; type: 'response'; id: string; ok: true; result: JsonObject }
  | { v: 1; type: 'response'; id: string; ok: false; error: ErrorBody };
export interface CancelMessage {
  v: 1;
  type: 'cancel';
  id: string;
}
export interface EventMessage {
  v: 1;
  type: 'event';
  event: string;
  data: JsonObject;
}
export type Message = RequestMessage | ResponseMessage | CancelMessage | EventMessage;

const ajv = new Ajv({ allErrors: false, strict: true, strictRequired: false });
const validateMessage = ajv.compile<Message>(messageSchema);
const compile = (pick: 'params' | 'result') =>
  new Map<string, ValidateFunction>(
    TOOL_NAMES.map((name) => [name, ajv.compile(TOOLS[name][pick])]),
  );
const paramValidators = compile('params');
const resultValidators = compile('result');

/** Describes the problem without echoing the value, which may be private. */
function problem(validate: ValidateFunction): string {
  const error = validate.errors?.[0];
  return error ? `${error.instancePath || 'value'} ${error.message ?? 'is invalid'}` : 'is invalid';
}

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(TOOLS, name);
}

export function isMessage(value: unknown): value is Message {
  return validateMessage(value);
}

export function parseMessage(json: string): Message {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new PhonePilotError('invalid_request', 'The message is not valid JSON.');
  }
  if (!validateMessage(value)) {
    throw new PhonePilotError(
      'invalid_request',
      `Invalid protocol message: ${problem(validateMessage)}.`,
      'Check that the PC and phone run compatible PhonePilot versions.',
    );
  }
  return value;
}

export function checkToolParams(tool: ToolName, params: unknown): JsonObject {
  const validate = paramValidators.get(tool);
  if (!validate?.(params)) {
    throw new PhonePilotError(
      'invalid_request',
      `Invalid parameters for ${tool}: ${validate ? problem(validate) : 'unknown tool'}.`,
      TOOLS[tool].description,
    );
  }
  return params as JsonObject;
}

export function checkToolResult(tool: ToolName, result: unknown): JsonObject {
  const validate = resultValidators.get(tool);
  if (!validate?.(result)) {
    throw new PhonePilotError('internal', `The driver returned a malformed ${tool} result.`);
  }
  return result as JsonObject;
}

type PhoneSchemas = typeof phoneFile;
export type PhoneMethod = keyof PhoneSchemas['methods'];
export type PhoneEvent = keyof PhoneSchemas['events'];

const phoneValidators = new Map<string, ValidateFunction>([
  ...Object.entries(phoneFile.methods).flatMap(([name, { params, result }]) => [
    [`params:${name}`, ajv.compile(params)] as const,
    [`result:${name}`, ajv.compile(result)] as const,
  ]),
  ...Object.entries(phoneFile.events).map(
    ([name, schema]) => [`event:${name}`, ajv.compile(schema)] as const,
  ),
]);

/** Checks messages that only the phone and core exchange, such as pairing and file chunks. */
export function checkPhoneData(
  kind: 'params' | 'result' | 'event',
  name: PhoneMethod | PhoneEvent,
  value: unknown,
): JsonObject {
  const validate = phoneValidators.get(`${kind}:${name}`);
  if (!validate?.(value)) {
    throw new PhonePilotError(
      'invalid_request',
      `Invalid ${name} ${kind}: ${validate ? problem(validate) : 'unknown name'}.`,
      'Check that the PC and phone run compatible PhonePilot versions.',
    );
  }
  return value as JsonObject;
}
