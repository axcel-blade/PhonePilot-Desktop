import type { JsonObject, ToolName } from '../shared/api.js';

/** What each tool does, as a question to the owner would put it. */
export const TITLES: Record<ToolName, string> = {
  list_devices: 'List phones',
  connection_status: 'Check the connection',
  device_info: 'Read phone details',
  get_ui_tree: 'Read the screen',
  screenshot: 'Take a screenshot',
  get_notifications: 'Read notifications',
  get_clipboard: 'Read the clipboard',
  pull_file: 'Copy a file to this PC',
  tap: 'Tap the screen',
  swipe: 'Swipe on the screen',
  type_text: 'Type text',
  press_key: 'Press a key',
  open_app: 'Open an app',
  set_clipboard: 'Change the clipboard',
  push_file: 'Copy a file to the phone',
  send_sms: 'Send a text message',
  make_call: 'Make a phone call',
  install_app: 'Install an app',
  delete_file: 'Delete a file from the phone',
};

const LABELS: Record<string, string> = {
  to: 'To',
  body: 'Message',
  text: 'Text',
  localName: 'File on this PC',
  remotePath: 'File on the phone',
  package: 'App',
  key: 'Key',
  elementId: 'Element',
  durationMs: 'Duration (ms)',
};

/** Every parameter, so nothing about an action can be left out of the question. */
export function details(params: JsonObject): { label: string; value: string }[] {
  return Object.entries(params).map(([name, value]) => ({
    label: LABELS[name] ?? name,
    value: reveal(typeof value === 'string' ? value : JSON.stringify(value)),
  }));
}

/** Invisible and direction-changing characters could make text look different from what is sent. */
export function reveal(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
    character === '\n'
      ? character
      : `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`,
  );
}
