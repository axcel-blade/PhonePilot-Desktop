import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkPhoneData,
  checkToolParams,
  ERROR_CODES,
  isMessage,
  messageSchema,
  parseMessage,
  TOOL_NAMES,
  type PhoneMethod,
  type ToolName,
} from '@phonepilot/protocol';

const load = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'));
const messages = load('messages') as { name: string; valid: boolean; message: unknown }[];
const params = load('tool-params') as { tool: ToolName; valid: boolean; params: unknown }[];
const phone = load('phone') as {
  kind: 'params' | 'result' | 'event';
  name: PhoneMethod;
  valid: boolean;
  value: unknown;
}[];

describe('shared fixtures', () => {
  it.each(messages)('message: $name (valid: $valid)', ({ valid, message }) => {
    expect(isMessage(message)).toBe(valid);
  });
  it.each(params)('params: $tool $params (valid: $valid)', ({ tool, valid, params: value }) => {
    if (valid) expect(checkToolParams(tool, value)).toEqual(value);
    else expect(() => checkToolParams(tool, value)).toThrow('Invalid parameters');
  });
  it.each(phone)('phone $kind: $name (valid: $valid)', ({ kind, name, valid, value }) => {
    if (valid) expect(checkPhoneData(kind, name, value)).toEqual(value);
    else expect(() => checkPhoneData(kind, name, value)).toThrow('Invalid');
  });
  it('covers every tool with a valid example', () => {
    expect(new Set(params.filter((p) => p.valid).map((p) => p.tool))).toEqual(new Set(TOOL_NAMES));
  });
});

describe('protocol', () => {
  it('keeps error codes in step with the schema', () => {
    expect(messageSchema.definitions.error.properties.code.enum).toEqual([...ERROR_CODES]);
  });
  it('rejects broken JSON with a typed error', () => {
    expect(() => parseMessage('{')).toThrow(expect.objectContaining({ code: 'invalid_request' }));
  });
  it('does not echo private values in validation errors', () => {
    expect(() => checkToolParams('send_sms', { to: 'secret-value', body: 'x' })).toThrow(
      expect.not.objectContaining({ message: expect.stringContaining('secret-value') as string }),
    );
  });
});
