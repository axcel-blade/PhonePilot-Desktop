import { useEffect, useState } from 'react';
import type { Permission, Settings } from '../shared/api.js';
import { TITLES } from './actions.js';
import type { PageProps } from './App.js';

const GROUPS = [
  { category: 'read', title: 'Reading', note: 'These do not change anything on the phone.' },
  { category: 'act', title: 'Acting', note: 'These control the phone.' },
  {
    category: 'sensitive',
    title: 'Sensitive',
    note: 'These always ask you first. They cannot be allowed without asking.',
  },
] as const;
const CHOICES: Record<Permission, string> = { allow: 'Allow', ask: 'Ask me', deny: 'Never' };

export function Rules({ run }: PageProps) {
  const [settings, setSettings] = useState<Settings>();
  const api = window.phonepilot;
  useEffect(() => {
    void run(async () => setSettings(await api.settings()));
  }, [api, run]);
  if (!settings) return null;
  const save = (change: Promise<Settings>) => run(async () => setSettings(await change));
  return (
    <>
      <p>Changes apply at once, to every AI client.</p>
      {GROUPS.map(({ category, title, note }) => (
        <section className="card" key={category}>
          <h2>{title}</h2>
          <p className="muted">{note}</p>
          {settings.tools
            .filter((item) => item.category === category)
            .map(({ tool, permission }) => (
              <label className="setting" key={tool}>
                <span>{TITLES[tool]}</span>
                <select
                  value={permission}
                  onChange={(event) =>
                    void save(api.setPermission(tool, event.target.value as Permission))
                  }
                >
                  {(Object.keys(CHOICES) as Permission[])
                    .filter((choice) => category !== 'sensitive' || choice !== 'allow')
                    .map((choice) => (
                      <option key={choice} value={choice}>
                        {CHOICES[choice]}
                      </option>
                    ))}
                </select>
              </label>
            ))}
        </section>
      ))}
      <Apps settings={settings} save={save} />
    </>
  );
}

function Apps({
  settings: { blockedApps, allowedApps },
  save,
}: {
  settings: Settings;
  save: (change: Promise<Settings>) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [blocked, setBlocked] = useState<boolean>();
  const api = window.phonepilot;
  const app = name.trim();
  const check = (text: string) => {
    setName(text);
    setBlocked(undefined);
    if (text.trim()) void api.isBlocked(text.trim()).then(setBlocked);
  };
  const without = (list: string[]) =>
    list.filter((item) => item.toLowerCase() !== app.toLowerCase());
  const set = async (nextBlocked: string[], nextAllowed: string[]) => {
    await save(api.setApps(nextBlocked, nextAllowed));
    check('');
  };
  return (
    <section className="card">
      <h2>Blocked apps</h2>
      <p>
        PhonePilot does not read or control these apps. Well-known banking, payment, password and
        authenticator apps are always on the list, but it cannot know every app.{' '}
        <strong>Add your own bank.</strong>
      </p>
      <form className="row" onSubmit={(event) => event.preventDefault()}>
        <input
          aria-label="Package name"
          placeholder="Package name, such as com.example.bank"
          value={name}
          spellCheck={false}
          onChange={(event) => check(event.target.value)}
        />
        {blocked === false && (
          <button onClick={() => void set([...without(blockedApps), app], without(allowedApps))}>
            Block
          </button>
        )}
        {blocked === true && (
          <button onClick={() => void set(without(blockedApps), [...without(allowedApps), app])}>
            Unblock
          </button>
        )}
      </form>
      {app !== '' && blocked !== undefined && (
        <p role="status">{blocked ? 'This app is blocked.' : 'This app is not blocked.'}</p>
      )}
      <p className="muted">
        The package name is the last part of the app&apos;s address on Google Play, after
        &quot;id=&quot;.
      </p>
      <AppList
        title="Blocked by you"
        apps={blockedApps}
        remove={(item) =>
          save(
            api.setApps(
              blockedApps.filter((x) => x !== item),
              allowedApps,
            ),
          )
        }
      />
      <AppList
        title="Unblocked by you"
        apps={allowedApps}
        remove={(item) =>
          save(
            api.setApps(
              blockedApps,
              allowedApps.filter((x) => x !== item),
            ),
          )
        }
      />
    </section>
  );
}

function AppList({
  title,
  apps,
  remove,
}: {
  title: string;
  apps: string[];
  remove: (app: string) => Promise<void>;
}) {
  if (apps.length === 0) return null;
  return (
    <>
      <h3>{title}</h3>
      <ul className="apps">
        {apps.map((app) => (
          <li key={app}>
            <code>{app}</code>
            <button aria-label={`Remove ${app}`} onClick={() => void remove(app)}>
              Remove
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
