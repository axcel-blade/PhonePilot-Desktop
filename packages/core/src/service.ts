import { rm } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  checkToolParams,
  checkToolResult,
  isToolName,
  PhonePilotError,
  TOOLS,
  type ErrorBody,
  type JsonObject,
  type ToolName,
} from '@phonepilot/protocol';
import type { CallContext, DeviceInfo, Driver, Foreground } from './driver.js';
import { checkRemotePath, reserveIncoming, resolveOutgoing } from './files.js';
import { redactParams, type ActionLog } from './log.js';
import { OWN_APP, type Policy } from './policy.js';

export interface ApprovalRequest {
  tool: ToolName;
  deviceId: string;
  deviceName: string;
  /** The exact, unredacted parameters, to show to the owner. */
  params: JsonObject;
}

export interface Approver {
  approve(request: ApprovalRequest, signal: AbortSignal): Promise<boolean>;
}

/** Used without the desktop app: nobody can be asked, so the answer is always no. */
export const denyAll: Approver = { approve: () => Promise.resolve(false) };

export interface ServiceOptions {
  drivers: Driver[];
  policy: Policy;
  log: ActionLog;
  transferDir: string;
  maxFileBytes: number;
  approver?: Approver;
  approvalTimeoutMs?: number;
  toolTimeoutMs?: number;
  fileTimeoutMs?: number;
  stopped?: boolean;
}

export interface CallRequest {
  tool: string;
  deviceId?: string | undefined;
  params?: unknown;
}
export type CallResult = { ok: true; result: JsonObject } | { ok: false; error: ErrorBody };

interface LogDetails {
  deviceId?: string;
  transport?: string;
  params: JsonObject;
}

const FILE_TOOLS: ReadonlySet<ToolName> = new Set(['pull_file', 'push_file', 'install_app']);
/** Tools that look at or touch the screen, so they must not work on the lock screen. */
const SCREEN_TOOLS: ReadonlySet<ToolName> = new Set([
  'get_ui_tree',
  'screenshot',
  'tap',
  'swipe',
  'type_text',
]);

/** The only way to reach a phone. Every rule is enforced here, whoever the client is. */
export class PhoneService {
  private stopController = new AbortController();
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly options: ServiceOptions) {
    if (options.stopped) this.stopController.abort();
  }

  get stopped(): boolean {
    return this.stopController.signal.aborted;
  }

  /** Cancels everything in progress and refuses new calls until resume(). */
  stop(): void {
    this.stopController.abort();
  }

  resume(): void {
    if (this.stopped) this.stopController = new AbortController();
  }

  async call(request: CallRequest, clientSignal?: AbortSignal): Promise<CallResult> {
    const started = Date.now();
    const details: LogDetails = { params: {} };
    let outcome: CallResult;
    try {
      const signals = [this.stopController.signal, ...(clientSignal ? [clientSignal] : [])];
      const result = await this.run(request, AbortSignal.any(signals), details);
      outcome = { ok: true, result };
    } catch (error) {
      outcome = { ok: false, error: this.describe(error).toBody() };
    }
    await this.options.log
      .write({
        time: new Date(started).toISOString(),
        tool: isToolName(request.tool) ? request.tool : '(unknown)',
        ...details,
        outcome: outcome.ok ? 'ok' : outcome.error.code,
        ms: Date.now() - started,
      })
      .catch((error: unknown) => console.error('Could not write the action log:', error));
    return outcome;
  }

  private async run(
    request: CallRequest,
    signal: AbortSignal,
    details: LogDetails,
  ): Promise<JsonObject> {
    const { policy } = this.options;
    const { tool } = request;
    if (!isToolName(tool)) {
      throw new PhonePilotError('invalid_request', 'There is no tool with that name.');
    }
    const params = { ...checkToolParams(tool, request.params ?? {}) };
    details.params = redactParams(tool, params);

    const isStatus = tool === 'list_devices' || tool === 'connection_status';
    if (!isStatus) this.assertRunning();
    const permission = policy.permission(tool);
    if (permission === 'deny') {
      throw new PhonePilotError(
        'permission_denied',
        `The owner has turned off ${tool}.`,
        'Only the owner can change permissions, in PhonePilot on the PC.',
      );
    }
    // Status must keep working while STOP is active, so it ignores the STOP signal.
    if (isStatus) {
      const { stopped, devices } = await this.status();
      const wanted = tool === 'list_devices' ? undefined : request.deviceId;
      return {
        stopped,
        devices: devices.filter(({ id }) => wanted === undefined || id === wanted),
      };
    }

    const { driver, info } = await this.pickDevice(
      request.deviceId,
      AbortSignal.any([signal, AbortSignal.timeout(this.toolTimeout(tool))]),
    );
    details.deviceId = info.id;
    details.transport = info.transport;

    const reason = driver.unsupported(info.id, tool);
    if (reason) throw new PhonePilotError('unsupported', `${tool} is not supported: ${reason}`);
    details.transport = driver.transportFor?.(info.id, tool) ?? info.transport;
    if (typeof params['remotePath'] === 'string') {
      params['remotePath'] = checkRemotePath(params['remotePath']);
    }
    if (tool === 'open_app') policy.assertNotBlocked([params['package'] as string]);
    if (permission === 'ask') await this.requireApproval(tool, info, params, signal);

    const context: CallContext = {
      signal: AbortSignal.any([signal, AbortSignal.timeout(this.toolTimeout(tool))]),
      dispatched: false,
      maxFileBytes: this.options.maxFileBytes,
    };
    try {
      return await abortable(
        this.exclusive(info.id, () => this.execute(driver, info.id, tool, params, context)),
        context.signal,
      );
    } catch (error) {
      throw this.explainFailure(error, tool, context);
    }
  }

  private async execute(
    driver: Driver,
    deviceId: string,
    tool: ToolName,
    params: JsonObject,
    context: CallContext,
  ): Promise<JsonObject> {
    const { policy, transferDir, maxFileBytes } = this.options;
    const { signal } = context;
    const checkScreen = async () =>
      this.checkForeground(tool, params, await driver.foreground(deviceId, signal));

    signal.throwIfAborted();
    // "wake" must work while the screen is off, when no app is in the foreground.
    if (!(tool === 'press_key' && params['key'] === 'wake')) await checkScreen();
    signal.throwIfAborted();

    if (tool === 'pull_file') {
      const path = await reserveIncoming(transferDir, params['remotePath'] as string);
      context.localPath = path;
      try {
        const pulled = await driver.call(deviceId, tool, params, context);
        await checkScreen();
        return { ...pulled, savedAs: basename(path), folder: transferDir };
      } catch (error) {
        await rm(path, { force: true });
        throw error;
      }
    }
    if (tool === 'push_file' || tool === 'install_app') {
      const name = params['localName'] as string;
      context.localPath = await resolveOutgoing(transferDir, name, maxFileBytes);
    }
    const result = checkToolResult(tool, await driver.call(deviceId, tool, params, context));

    // A blocked app may have come to the front while reading. If so, this drops the result.
    if (TOOLS[tool].category === 'read') await checkScreen();
    if (tool === 'get_ui_tree') {
      policy.assertNotBlocked([result['app'] as string]);
      return { ...result, elements: (result['elements'] as JsonObject[]).map(hidePassword) };
    }
    if (tool === 'get_notifications') {
      const all = result['notifications'] as { app: string }[];
      const visible = all.filter(({ app }) => !policy.isBlocked(app));
      return { notifications: visible, hiddenFromBlockedApps: all.length - visible.length };
    }
    return result;
  }

  private checkForeground(tool: ToolName, params: JsonObject, foreground: Foreground): void {
    // Home only leaves the PhonePilot app. Without it, every tool would be stuck while it is open.
    const leaving = tool === 'press_key' && params['key'] === 'home';
    this.options.policy.assertNotBlocked(
      foreground.apps.filter((app) => !(leaving && app === OWN_APP)),
    );
    if (foreground.systemSurface && SCREEN_TOOLS.has(tool)) {
      throw new PhonePilotError(
        'screen_unavailable',
        'The lock screen or notification shade is showing.',
        'Unlock the phone yourself, or close the shade with press_key home. Use get_notifications to read notifications.',
      );
    }
    const { screen } = foreground;
    if (!screen) return;
    for (const [key, value] of Object.entries(params)) {
      const limit = /^x\d?$/.test(key) ? screen.width : /^y\d?$/.test(key) ? screen.height : null;
      if (limit !== null && (value as number) >= limit) {
        throw new PhonePilotError(
          'invalid_request',
          `${key} is outside the screen, which is ${screen.width} x ${screen.height}.`,
        );
      }
    }
  }

  private explainFailure(error: unknown, tool: ToolName, context: CallContext): unknown {
    const aborted = context.signal.aborted;
    const lost =
      error instanceof PhonePilotError &&
      (error.code === 'connection_lost' || error.code === 'timeout');
    if (TOOLS[tool].category !== 'read' && context.dispatched && (aborted || lost)) {
      return new PhonePilotError(
        'outcome_unknown',
        `${tool} was interrupted after it was sent, so it may or may not have happened.`,
        'Do not repeat it blindly. Check the phone first, for example with get_ui_tree.',
      );
    }
    if (!aborted) return error;
    if (this.stopped) return stoppedError();
    return new PhonePilotError(
      'timeout',
      `${tool} was cancelled or took too long. It did not change anything on the phone.`,
      'Check that the phone is awake and connected, then try again.',
    );
  }

  private async requireApproval(
    tool: ToolName,
    device: DeviceInfo,
    params: JsonObject,
    signal: AbortSignal,
  ): Promise<void> {
    const { approver = denyAll, approvalTimeoutMs = 60_000 } = this.options;
    const limit = AbortSignal.any([signal, AbortSignal.timeout(approvalTimeoutMs)]);
    const request = { tool, deviceId: device.id, deviceName: device.name, params: { ...params } };
    // No answer, an error and a timeout all mean no.
    const approved = await abortable(approver.approve(request, limit), limit).catch(() => false);
    this.assertRunning();
    if (!approved) {
      throw new PhonePilotError(
        'approval_denied',
        `${tool} was not approved.`,
        approver === denyAll
          ? 'It needs an approval popup. The owner has to run PhonePilot with the desktop app instead of "pnpm core start".'
          : 'The owner pressed Deny or did not answer in time.',
      );
    }
  }

  private assertRunning(): void {
    if (this.stopped) throw stoppedError();
  }

  /** For the owner's screens: does not touch the phone and is not logged. */
  async status(): Promise<{ stopped: boolean; devices: DeviceInfo[] }> {
    const found = await this.devices(AbortSignal.timeout(this.toolTimeout('list_devices')));
    return { stopped: this.stopped, devices: found.map(({ info }) => info) };
  }

  private async devices(signal: AbortSignal): Promise<{ driver: Driver; info: DeviceInfo }[]> {
    const lists = await Promise.all(
      this.options.drivers.map(async (driver) =>
        (await driver.listDevices(signal)).map((info) => ({ driver, info })),
      ),
    );
    return lists.flat();
  }

  private async pickDevice(id: string | undefined, signal: AbortSignal) {
    const all = await this.devices(signal);
    const matches = id === undefined ? all : all.filter(({ info }) => info.id === id);
    const ready = matches.filter(({ info }) => info.state === 'ready');
    if (ready.length > 1) {
      throw new PhonePilotError(
        'device_ambiguous',
        'More than one phone is connected.',
        'Call list_devices and pass a deviceId.',
      );
    }
    if (ready[0]) return ready[0];
    const other = matches[0]?.info;
    if (other?.state === 'unauthorized') {
      throw new PhonePilotError(
        'device_not_ready',
        'The phone has not authorised this PC.',
        'Unlock the phone and accept the "Allow USB debugging?" prompt.',
      );
    }
    if (other) {
      throw new PhonePilotError(
        'device_not_ready',
        'The phone is offline.',
        'Open PhonePilot on the phone, or reconnect the cable or wireless debugging.',
      );
    }
    throw new PhonePilotError(
      'no_device',
      id === undefined ? 'No phone is connected.' : 'No phone with that deviceId is connected.',
      'Pair the PhonePilot app with this PC, or turn on USB debugging and connect a data cable (see the README).',
    );
  }

  /** Runs one task at a time per phone, so a check and its action are never interleaved. */
  private exclusive<T>(deviceId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(deviceId) ?? Promise.resolve();
    const next = previous.then(task);
    this.queues.set(
      deviceId,
      next.catch(() => undefined),
    );
    return next;
  }

  private toolTimeout(tool: ToolName): number {
    return FILE_TOOLS.has(tool)
      ? (this.options.fileTimeoutMs ?? 240_000)
      : (this.options.toolTimeoutMs ?? 30_000);
  }

  private describe(error: unknown): PhonePilotError {
    if (error instanceof PhonePilotError) return error;
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      return this.stopped
        ? stoppedError()
        : new PhonePilotError('timeout', 'The request was cancelled or took too long.');
    }
    console.error('Unexpected error:', error);
    return new PhonePilotError(
      'internal',
      'Something went wrong inside PhonePilot.',
      'See the window where the core service is running for details.',
    );
  }
}

function stoppedError(): PhonePilotError {
  return new PhonePilotError(
    'stopped',
    'STOP is active: all phone actions are blocked.',
    'Only the owner can lift it, in PhonePilot on the PC.',
  );
}

function hidePassword(element: JsonObject): JsonObject {
  if (!(element['flags'] as string[] | undefined)?.includes('password')) return element;
  const safe = { ...element };
  delete safe['text'];
  delete safe['description'];
  return safe;
}

/** Settles as soon as the signal aborts, even if the task takes a while to notice. */
function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    void task.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
