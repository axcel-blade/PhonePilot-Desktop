/** Must match the enum in schemas/message.schema.json (checked by a test). */
export const ERROR_CODES = [
  'invalid_request',
  'unauthorized',
  'unsupported',
  'permission_denied',
  'approval_denied',
  'app_blocked',
  'foreground_unknown',
  'screen_unavailable',
  'stopped',
  'no_device',
  'device_ambiguous',
  'device_not_ready',
  'stale_element',
  'password_field',
  'not_found',
  'too_large',
  'timeout',
  'outcome_unknown',
  'action_failed',
  'connection_lost',
  'core_unavailable',
  'internal',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorBody {
  code: ErrorCode;
  message: string;
  /** How to fix the problem. */
  hint?: string;
}

export class PhonePilotError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;

  constructor(code: ErrorCode, message: string, hint?: string) {
    super(message);
    this.name = 'PhonePilotError';
    this.code = code;
    this.hint = hint;
  }

  toBody(): ErrorBody {
    return {
      code: this.code,
      message: this.message,
      ...(this.hint === undefined ? {} : { hint: this.hint }),
    };
  }

  static fromBody(body: ErrorBody): PhonePilotError {
    return new PhonePilotError(body.code, body.message, body.hint);
  }
}
