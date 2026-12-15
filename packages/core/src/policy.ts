import {
  isToolName,
  PhonePilotError,
  TOOL_NAMES,
  TOOLS,
  type ToolName,
} from '@phonepilot/protocol';

export type Permission = 'allow' | 'ask' | 'deny';

export interface PolicyConfig {
  permissions?: Record<string, unknown>;
  /** Extra packages to block. */
  blockedApps?: string[];
  /** Packages to unblock even though a default rule matches them. */
  allowedApps?: string[];
}

/** The Android app itself. Only the owner may use its screens. */
export const OWN_APP = 'app.phonepilot';

/** Well-known packages whose names do not all match BLOCKED_PATTERN. */
const BLOCKED_PACKAGES = new Set([
  // Payments and finance
  'com.paypal.android.p2pmobile',
  'com.venmo',
  'com.squareup.cash',
  'com.samsung.android.spay',
  'com.samsung.android.spaylite',
  'com.google.android.apps.nbu.paisa.user',
  'com.phonepe.app',
  'net.one97.paytm',
  'com.transferwise.android',
  'com.revolut.revolut',
  'de.number26.android',
  'co.uk.getmondo',
  'com.chase.sig.android',
  'com.infonow.bofa',
  'com.wf.wellsfargomobile',
  'com.konylabs.capitalone',
  'com.citi.citimobile',
  'com.robinhood.android',
  'com.coinbase.android',
  'com.binance.dev',
  'io.metamask',
  // Password managers and authenticators
  'com.x8bit.bitwarden',
  'com.onepassword.android',
  'com.agilebits.onepassword',
  'com.lastpass.lpandroid',
  'com.dashlane',
  'com.callpod.android_apps.keeper',
  'keepass2android.keepass2android',
  'com.kunzisoft.keepass.free',
  'com.kunzisoft.keepass.libre',
  'proton.android.pass',
  'com.samsung.android.samsungpass',
  'com.samsung.android.samsungpassautofill',
  'com.authy.authy',
  'com.beemdevelopment.aegis',
  'com.duosecurity.duomobile',
  'com.okta.android.auth',
  'org.fedorahosted.freeotp',
  'org.shadowice.flocke.andotp',
  // This app's own screens: only the owner should pair, unpair or lift STOP
  OWN_APP,
  // Android's own permission and install prompts: only the owner should answer these
  'com.android.permissioncontroller',
  'com.google.android.permissioncontroller',
  'com.android.packageinstaller',
  'com.google.android.packageinstaller',
]);

const BLOCKED_PATTERN =
  /bank|wallet|payment|paypal|authenticator|password|passwd|keepass|bitwarden|(^|[._])(pay|otp|totp|2fa|upi)([._]|$)/;

function defaultPermission(tool: ToolName): Permission {
  return TOOLS[tool].category === 'sensitive' ? 'ask' : 'allow';
}

export class Policy {
  private permissions: ReadonlyMap<ToolName, Permission> = new Map();
  private blocked: ReadonlySet<string> = new Set();
  private allowed: ReadonlySet<string> = new Set();

  constructor(config: PolicyConfig = {}) {
    this.update(config);
  }

  /** Replaces all rules, or throws and changes nothing. */
  update(config: PolicyConfig): void {
    const permissions = new Map<ToolName, Permission>();
    for (const tool of TOOL_NAMES) {
      permissions.set(tool, defaultPermission(tool));
    }
    for (const [tool, value] of Object.entries(config.permissions ?? {})) {
      if (!isToolName(tool)) throw new Error(`permissions: unknown tool "${tool}".`);
      if (value !== 'allow' && value !== 'ask' && value !== 'deny') {
        throw new Error(`permissions.${tool} must be "allow", "ask" or "deny".`);
      }
      if (value === 'allow' && TOOLS[tool].category === 'sensitive') {
        throw new Error(`permissions.${tool} is a sensitive tool: use "ask" or "deny".`);
      }
      permissions.set(tool, value);
    }
    this.permissions = permissions;
    this.blocked = new Set((config.blockedApps ?? []).map((app) => app.toLowerCase()));
    this.allowed = new Set(config.allowedApps ?? []);
  }

  /** What the owner added to the default rules. */
  get changes(): Required<PolicyConfig> {
    return {
      permissions: Object.fromEntries(
        [...this.permissions].filter(([tool, value]) => value !== defaultPermission(tool)),
      ),
      blockedApps: [...this.blocked],
      allowedApps: [...this.allowed],
    };
  }

  permission(tool: ToolName): Permission {
    return this.permissions.get(tool) ?? 'deny';
  }

  isBlocked(app: string): boolean {
    const lower = app.toLowerCase();
    if (this.blocked.has(lower)) return true;
    if (this.allowed.has(app)) return false;
    return BLOCKED_PACKAGES.has(lower) || BLOCKED_PATTERN.test(lower);
  }

  assertNotBlocked(apps: Iterable<string>): void {
    for (const app of apps) {
      if (this.isBlocked(app)) {
        throw new PhonePilotError(
          'app_blocked',
          `${app} is on the blocked-apps list, so PhonePilot will not read or control it.`,
          app === OWN_APP
            ? 'Leave it with press_key home. Only the owner can use the PhonePilot app.'
            : 'Switch to another app on the phone itself. Only the owner can change the list.',
        );
      }
    }
  }
}
