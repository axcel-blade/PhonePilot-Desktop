import { createServer, type Server } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { hostname, networkInterfaces } from 'node:os';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { TLSSocket } from 'node:tls';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  checkPhoneData,
  parseMessage,
  PhonePilotError,
  type JsonObject,
  type ResponseMessage,
} from '@phonepilot/protocol';
import type { TransportKind } from '../driver.js';
import { FramedTransport } from './framed-transport.js';
import type { Transport } from '../transport.js';
import { PhoneHub } from './hub.js';
import { certFingerprint, identityFingerprint, type Identity } from './identity.js';
import { Pairing, type PairedPhone, type PairingState, type PhoneStore } from './pairing.js';

const MAX_MESSAGE = 32 * 1024 * 1024;
const MAX_PAIRING_MESSAGE = 4096;
const MAX_SOCKETS = 50;
const MAX_BLUETOOTH_MESSAGE = 8 * 1024 * 1024;
const HANDSHAKE_MS = 15_000;

/** One WebSocket from a phone. The phone opened it, so connect() has nothing to do. */
export class WebSocketTransport implements Transport {
  constructor(private readonly socket: WebSocket) {}

  connect(): Promise<void> {
    return Promise.resolve();
  }

  send(message: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.send(message, (error) => {
        if (error) reject(new PhonePilotError('connection_lost', 'The phone is not connected.'));
        else resolve();
      });
    });
  }

  onMessage(handler: (message: string) => void): void {
    this.socket.on('message', (data, isBinary) => {
      if (isBinary) this.socket.terminate();
      else handler((data as Buffer).toString('utf8'));
    });
  }

  onClose(handler: () => void): void {
    this.socket.on('close', handler);
  }

  close(): Promise<void> {
    this.socket.terminate();
    return Promise.resolve();
  }
}

export interface PhoneServerOptions {
  identity: Identity;
  store: PhoneStore;
  /** Loopback only. Phones reach it through "adb reverse". */
  usbPort: number;
  /** Leave out to accept USB connections only. */
  wifi?: { port: number; address?: string };
  bluetoothMaxFileBytes?: number;
  pairingLifetimeMs?: number;
  pingIntervalMs?: number;
}

/**
 * Accepts phones over TLS 1.3. Both sides present a certificate: the phone pins the PC's one from the
 * QR code, and this server only accepts certificates of phones that were paired before.
 */
export class PhoneServer {
  readonly hub: PhoneHub;
  private readonly pairing: Pairing;
  private readonly servers: Server[] = [];
  private readonly sockets: WebSocketServer;
  private readonly pingTimer: NodeJS.Timeout;
  private ports = { usb: 0, wifi: 0 };
  private bluetoothAddress: string | undefined;

  private constructor(private readonly options: PhoneServerOptions) {
    this.pairing = new Pairing(options.store, options.pairingLifetimeMs);
    this.hub = new PhoneHub(
      options.store,
      () => this.pcInfo(),
      undefined,
      options.bluetoothMaxFileBytes,
    );
    this.sockets = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_MESSAGE,
      perMessageDeflate: false,
    });
    const alive = new WeakSet<WebSocket>();
    this.sockets.on('connection', (socket: WebSocket) => {
      alive.add(socket);
      socket.on('pong', () => alive.add(socket));
      socket.on('error', () => socket.terminate());
    });
    // Notices phones that went away without saying so.
    this.pingTimer = setInterval(() => {
      for (const socket of this.sockets.clients) {
        if (alive.delete(socket)) socket.ping();
        else socket.terminate();
      }
    }, options.pingIntervalMs ?? 10_000);
    this.pingTimer.unref();
  }

  static async start(options: PhoneServerOptions): Promise<PhoneServer> {
    const server = new PhoneServer(options);
    try {
      server.ports.usb = await server.listen('usb', options.usbPort, '127.0.0.1');
      if (options.wifi) {
        const { port, address = '0.0.0.0' } = options.wifi;
        server.ports.wifi = await server.listen('wifi', port, address);
      }
    } catch (error) {
      await server.close();
      throw error;
    }
    return server;
  }

  get usbPort(): number {
    return this.ports.usb;
  }
  get wifiPort(): number {
    return this.ports.wifi;
  }

  /** True when there is any reason for a phone to connect. */
  get expectsPhones(): boolean {
    return this.pairing.waiting || this.options.store.list().length > 0;
  }

  /** Phones learn this address from the QR code, or over any connection they already have. */
  setBluetoothAddress(address: string): void {
    if (address === this.bluetoothAddress) return;
    this.bluetoothAddress = address;
    void this.hub.announce();
  }

  /**
   * Takes a raw Bluetooth connection and secures it exactly like the others: TLS 1.3, with a pinned
   * certificate on both sides. Inside it, messages are length-prefixed.
   */
  acceptBluetooth(stream: Duplex): void {
    const socket = new TLSSocket(stream, { isServer: true, ...this.tlsOptions() });
    const timer = setTimeout(() => socket.destroy(), HANDSHAKE_MS);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      clearTimeout(timer);
      stream.destroy();
    });
    socket.once('secure', () => {
      clearTimeout(timer);
      const certificate = socket.getPeerX509Certificate();
      if (!certificate) {
        socket.destroy();
        return;
      }
      this.welcome(
        new FramedTransport(socket, MAX_PAIRING_MESSAGE),
        certFingerprint(certificate.raw),
      );
    });
  }

  /** There are no HTTP status codes here, so the first message says whether the phone is known. */
  private welcome(transport: FramedTransport, fingerprint: string): void {
    const phone = this.options.store.find(fingerprint);
    const pairing = !phone && this.pairing.waiting;
    const data = { paired: phone !== undefined, pairing };
    const sent = transport.send(JSON.stringify({ v: 1, type: 'event', event: 'welcome', data }));
    if (phone) {
      transport.maxMessage = MAX_BLUETOOTH_MESSAGE;
      this.attach(phone.id, 'bluetooth', transport, fingerprint);
    } else if (pairing) {
      this.pair(transport, fingerprint);
    } else {
      // Gives the phone a moment to read the answer.
      setTimeout(() => void transport.close(), 2000).unref();
    }
    sent.catch(() => undefined);
  }

  private attach(id: string, kind: TransportKind, transport: Transport, fingerprint: string): void {
    this.hub
      .attach(id, kind, transport)
      .then(() => {
        // The phone may have been unpaired while it was connecting.
        if (!this.options.store.find(fingerprint)) return this.hub.disconnect(id);
        return undefined;
      })
      .catch((error: unknown) => {
        console.error('Could not set up the phone connection:', error);
        void transport.close();
      });
  }

  private tlsOptions() {
    return {
      cert: this.options.identity.cert,
      key: this.options.identity.key,
      minVersion: 'TLSv1.3' as const,
      // Ask for a certificate, and compare its fingerprint ourselves: there is no authority.
      requestCert: true,
      rejectUnauthorized: false,
    };
  }

  /** Every phone that was paired, connected or not. */
  get paired(): readonly PairedPhone[] {
    return this.options.store.list();
  }

  /** Makes a code that is still showing useless. */
  cancelPairing(): void {
    this.pairing.cancel();
  }

  /** Starts pairing and returns the text for the QR code. */
  beginPairing(): { text: string; expiresInMs: number } {
    const { secret, expiresInMs } = this.pairing.begin();
    const { name, hosts, bluetooth } = this.pcInfo();
    const text = JSON.stringify({
      phonepilot: 1,
      name,
      secret,
      pin: identityFingerprint(this.options.identity),
      usbPort: this.ports.usb,
      wifiPort: this.ports.wifi,
      hosts,
      bluetooth,
    });
    return { text, expiresInMs };
  }

  get pairingState(): PairingState {
    return this.pairing.state;
  }

  async unpair(id: string): Promise<boolean> {
    const removed = await this.options.store.remove(id);
    await this.hub.disconnect(id);
    return removed;
  }

  async close(): Promise<void> {
    clearInterval(this.pingTimer);
    this.pairing.cancel();
    for (const socket of this.sockets.clients) socket.terminate();
    await Promise.all(
      this.servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
    );
  }

  private pcInfo(): JsonObject & { name: string; hosts: string[]; bluetooth?: string } {
    const wifi = this.ports.wifi !== 0;
    return {
      name: hostname().slice(0, 100),
      wifiPort: this.ports.wifi,
      hosts: wifi ? localAddresses() : [],
      ...(this.bluetoothAddress === undefined ? {} : { bluetooth: this.bluetoothAddress }),
    };
  }

  private async listen(kind: TransportKind, port: number, address: string): Promise<number> {
    const server = createServer({ ...this.tlsOptions(), handshakeTimeout: 10_000 });
    server.maxConnections = MAX_SOCKETS;
    server.headersTimeout = 10_000;
    server.on('request', (_request, response) => response.writeHead(404).end());
    server.on('tlsClientError', () => undefined);
    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      socket.on('error', () => undefined);
      this.upgrade(kind, request, socket, head);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, address, resolve);
    });
    server.on('error', (error) => console.error('Phone listener error:', error.message));
    this.servers.push(server);
    return (server.address() as AddressInfo).port;
  }

  private upgrade(
    kind: TransportKind,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const refuse = (status: string) =>
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    const certificate =
      request.socket instanceof TLSSocket ? request.socket.getPeerX509Certificate() : undefined;
    if (!certificate) {
      refuse('401 Unauthorized');
      return;
    }
    const fingerprint = certFingerprint(certificate.raw);

    if (request.url === '/pair' && this.pairing.waiting) {
      this.sockets.handleUpgrade(request, socket, head, (ws) => {
        this.sockets.emit('connection', ws, request);
        this.pair(new WebSocketTransport(ws), fingerprint);
      });
      return;
    }
    const phone = request.url === '/phone' ? this.options.store.find(fingerprint) : undefined;
    if (!phone) {
      // The app reads 401 as "this PC no longer knows me", and asks the owner to pair again.
      refuse(request.url === '/phone' ? '401 Unauthorized' : '404 Not Found');
      return;
    }
    this.sockets.handleUpgrade(request, socket, head, (ws) => {
      this.sockets.emit('connection', ws, request);
      this.attach(phone.id, kind, new WebSocketTransport(ws), fingerprint);
    });
  }

  /** Accepts exactly one pairing request, answers it and closes. */
  private pair(transport: Transport, fingerprint: string): void {
    const timer = setTimeout(() => void transport.close(), 10_000);
    transport.onClose(() => clearTimeout(timer));
    let used = false;
    transport.onMessage((text) => {
      void (async () => {
        if (used || text.length > MAX_PAIRING_MESSAGE) {
          await transport.close();
          return;
        }
        used = true;
        const message = parseMessage(text);
        if (message.type !== 'request' || message.method !== 'pair') {
          await transport.close();
          return;
        }
        const params = checkPhoneData('params', 'pair', message.params);
        const phone = await this.pairing.claim(
          params['secret'] as string,
          fingerprint,
          params['name'] as string,
        );
        const base = { v: 1, type: 'response', id: message.id } as const;
        const reply: ResponseMessage = phone
          ? { ...base, ok: true, result: { pcName: this.pcInfo().name } }
          : {
              ...base,
              ok: false,
              error: {
                code: 'unauthorized',
                message: 'The pairing code is wrong, used or too old.',
                hint: 'Show a new code on the PC and scan it.',
              },
            };
        await transport.send(JSON.stringify(reply));
        // The phone closes after reading the answer. If it does not, the timer above will.
      })().catch(() => void transport.close());
    });
  }
}

/** This PC's IPv4 addresses on real networks, for the QR code. */
function localAddresses(): string[] {
  const all = Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    (addresses ?? [])
      .filter(
        ({ family, internal, address }) =>
          family === 'IPv4' && !internal && !address.startsWith('169.254.'),
      )
      .map(({ address }) => ({
        address,
        virtual: /vEthernet|WSL|Virtual|VMware|Docker|Hyper-V/i.test(name),
      })),
  );
  return all
    .sort((a, b) => Number(a.virtual) - Number(b.virtual))
    .map(({ address }) => address)
    .slice(0, 4);
}
