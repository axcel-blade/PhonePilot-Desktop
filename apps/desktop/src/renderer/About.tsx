import type { PageProps } from './App.js';
import black from './images/axcel-blade-black.svg';
import white from './images/axcel-blade-white.svg';

const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function About({ state: { update }, run }: PageProps) {
  const api = window.phonepilot;
  const { activity, available } = update;
  const busy = activity !== 'idle';
  return (
    <>
      <section className="card">
        <h2>{available === undefined ? 'PhonePilot' : `PhonePilot ${available} is available`}</h2>
        <p>
          {available === undefined ? 'Version' : 'You have version'} {update.version}
        </p>
        {activity === 'downloading' && (
          <p>
            <label>
              Downloading... {update.percent}%{' '}
              <progress value={update.percent} max={100}>
                {update.percent}%
              </progress>
            </label>
          </p>
        )}
        {activity === 'installing' && (
          <p role="status">Installing. PhonePilot closes and opens again by itself.</p>
        )}
        {update.problem !== undefined && (
          <p className="note error" role="alert">
            {update.problem}
          </p>
        )}
        {!busy && available === undefined && update.checkedAt !== undefined && (
          <p role="status">
            This is the latest version. Last checked {time.format(new Date(update.checkedAt))}.
          </p>
        )}
        {available !== undefined && !busy && (
          <p className="muted">
            {update.canInstall
              ? 'Your phones are disconnected for a moment. Pairings and settings stay. Update the phone app too.'
              : 'You run PhonePilot from source, so update it with Git.'}
          </p>
        )}
        <div className="row">
          {available !== undefined && update.canInstall && (
            <button
              className="primary"
              disabled={busy}
              onClick={() => void run(() => api.installUpdate())}
            >
              Update
            </button>
          )}
          <button disabled={busy} onClick={() => void run(() => api.checkForUpdate())}>
            {activity === 'checking' ? 'Checking...' : 'Check now'}
          </button>
          {available !== undefined && (
            <button onClick={() => void run(() => api.openReleasePage())}>What is new</button>
          )}
        </div>
      </section>
      <section className="card">
        <label className="setting">
          <span>Look for new versions once a day</span>
          <input
            type="checkbox"
            checked={update.automatic}
            onChange={(event) => {
              const { checked } = event.target;
              void run(() => api.setAutomaticUpdates(checked));
            }}
          />
        </label>
        <p className="muted">
          PhonePilot asks GitHub for its latest version. GitHub sees your internet address, as with
          any website, but nothing about you or your phones. Nothing is installed until you press
          Update.
        </p>
      </section>
      <footer className="credit">
        <picture>
          <source srcSet={white} media="(prefers-color-scheme: dark)" />
          <img src={black} alt="Developed by Axcel Blade" />
        </picture>
        <p className="muted">© 2026 Axcel Blade. MIT License.</p>
      </footer>
    </>
  );
}
