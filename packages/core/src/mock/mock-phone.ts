import { crc32, deflateSync } from 'node:zlib';
import {
  checkToolParams,
  isToolName,
  parseMessage,
  PhonePilotError,
  type JsonObject,
  type Message,
} from '@phonepilot/protocol';
import type { Transport } from '../transport.js';

const WIDTH = 1080;
const HEIGHT = 2400;

/** A pretend phone that speaks the real protocol, so everything can run without a device. */
export class MockPhone {
  foregroundApps = ['com.example.notes'];
  systemSurface = false;
  clipboard = '';
  typed = '';
  passwordFocused = false;
  /** Methods the phone should receive but never answer. */
  readonly ignored = new Set<string>();
  /** The methods that were received, in order. */
  readonly received: string[] = [];
  cancelCount = 0;
  /** Called while a method is being handled, to simulate things changing at a bad moment. */
  onMethod: ((method: string) => void) | undefined;
  notifications = [
    { app: 'com.example.chat', title: 'Sam', text: 'Lunch at 1?' },
    { app: 'com.example.mybank', title: 'Payment', text: 'You spent 20' },
  ];
  private snapshot = 0;

  constructor(private readonly transport: Transport) {
    transport.onMessage((text) => void this.receive(text));
  }

  connect(): Promise<void> {
    return this.transport.connect();
  }

  private async receive(text: string): Promise<void> {
    const message = parseMessage(text);
    if (message.type === 'cancel') this.cancelCount++;
    if (message.type !== 'request') return;
    this.received.push(message.method);
    if (this.ignored.has(message.method)) return;
    const base = { v: 1, type: 'response', id: message.id } as const;
    let reply: Message;
    try {
      reply = { ...base, ok: true, result: this.handle(message.method, message.params) };
    } catch (error) {
      const known =
        error instanceof PhonePilotError
          ? error
          : new PhonePilotError('internal', 'The mock phone failed.');
      reply = { ...base, ok: false, error: known.toBody() };
    }
    this.onMethod?.(message.method);
    await this.transport.send(JSON.stringify(reply)).catch(() => undefined);
  }

  private handle(method: string, params: JsonObject): JsonObject {
    if (method === 'get_foreground') {
      return {
        apps: this.foregroundApps,
        systemSurface: this.systemSurface,
        screen: { width: WIDTH, height: HEIGHT },
      };
    }
    if (!isToolName(method)) throw new PhonePilotError('unsupported', 'Unknown method.');
    checkToolParams(method, params);
    switch (method) {
      case 'device_info':
        return { model: 'Mock phone', androidVersion: '16', batteryPercent: 80 };
      case 'get_ui_tree':
        return this.uiTree();
      case 'screenshot':
        return {
          mimeType: 'image/png',
          width: WIDTH,
          height: HEIGHT,
          data: blankPng(WIDTH, HEIGHT).toString('base64'),
        };
      case 'get_notifications':
        return { notifications: this.notifications };
      case 'get_clipboard':
        return { text: this.clipboard };
      case 'set_clipboard':
        this.clipboard = String(params['text']);
        break;
      case 'tap': {
        const id = params['elementId'];
        if (typeof id === 'string' && !id.startsWith(`s${this.snapshot}:`)) {
          throw new PhonePilotError(
            'stale_element',
            'That element is from an older screen.',
            'Call get_ui_tree again and use a new ID.',
          );
        }
        break;
      }
      case 'type_text':
        if (this.passwordFocused) {
          throw new PhonePilotError('password_field', 'A password field has focus.');
        }
        this.typed += String(params['text']);
        break;
      case 'open_app':
        this.foregroundApps = [String(params['package'])];
        break;
      case 'swipe':
      case 'press_key':
      case 'send_sms':
      case 'make_call':
      case 'delete_file':
        break;
      default:
        throw new PhonePilotError('unsupported', `The mock phone does not support ${method}.`);
    }
    return { sent: true };
  }

  private uiTree(): JsonObject {
    const id = ++this.snapshot;
    return {
      app: this.foregroundApps[0] ?? '',
      truncated: false,
      elements: [
        { id: `s${id}:0`, role: 'button', text: 'Save', bounds: [40, 200, 300, 320] },
        {
          id: `s${id}:1`,
          role: 'textbox',
          text: 'hunter2',
          bounds: [40, 400, 1040, 520],
          flags: ['editable', 'password'],
        },
      ],
    };
  }
}

function blankPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8-bit greyscale
  const pixels = Buffer.alloc((width + 1) * height, 0xff);
  for (let row = 0; row < height; row++) pixels[row * (width + 1)] = 0; // no row filter
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
