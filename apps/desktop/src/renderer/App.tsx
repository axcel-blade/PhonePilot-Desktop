import { useCallback, useEffect, useState } from 'react';
import type { State } from '../shared/api.js';
import { About } from './About.js';
import { Activity } from './Activity.js';
import { Connect } from './Connect.js';
import { Devices } from './Devices.js';
import { message } from './hooks.js';
import { Rules } from './Rules.js';

const PAGES = { Phones: Devices, Permissions: Rules, Activity, 'Connect an AI': Connect, About };
type PageName = keyof typeof PAGES;

export interface PageProps {
  state: State;
  /** Runs something, shows what went wrong, and then reads the state again. */
  run: (action: () => Promise<unknown>) => Promise<void>;
}

export function App() {
  const [page, setPage] = useState<PageName>('Phones');
  const [state, setState] = useState<State>();
  const [problem, setProblem] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      setState(await window.phonepilot.state());
    } catch (error) {
      setProblem(message(error));
    }
  }, []);
  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      setProblem(undefined);
      try {
        await action();
      } catch (error) {
        setProblem(message(error));
      }
      await refresh();
    },
    [refresh],
  );

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let ended = false;
    const loop = async () => {
      if (!document.hidden) await refresh();
      // The cleanup can run while refresh() is busy.
      if (!ended) timer = setTimeout(() => void loop(), 2000);
    };
    void loop();
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  }, [refresh]);

  if (!state) return <main className="page">{problem ?? 'Starting...'}</main>;
  const Page = PAGES[page];
  return (
    <div className="layout">
      <nav aria-label="Pages">
        <strong className="brand">PhonePilot</strong>
        {(Object.keys(PAGES) as PageName[]).map((name) => (
          <button
            key={name}
            className="link"
            aria-current={name === page ? 'page' : undefined}
            onClick={() => {
              setProblem(undefined);
              setPage(name);
            }}
          >
            {name}
          </button>
        ))}
        <StopButton stopped={state.stopped} run={run} />
      </nav>
      <main className="page">
        {state.mock && <p className="note">This is a pretend phone, for trying things out.</p>}
        {state.update.available !== undefined && page !== 'About' && (
          <p className="note">
            PhonePilot {state.update.available} is available.{' '}
            <button onClick={() => setPage('About')}>See the update</button>
          </p>
        )}
        {problem !== undefined && (
          <p className="note error" role="alert">
            {problem}
          </p>
        )}
        <h1>{page}</h1>
        <Page state={state} run={run} />
      </main>
    </div>
  );
}

function StopButton({ stopped, run }: { stopped: boolean; run: PageProps['run'] }) {
  // "Allow again" appears where STOP was, so a second hurried click must not undo STOP.
  const [asking, setAsking] = useState(false);
  const set = (value: boolean) => {
    setAsking(false);
    void run(() => window.phonepilot.setStopped(value));
  };
  if (!stopped) {
    return (
      <button className="stop" onClick={() => set(true)}>
        STOP
      </button>
    );
  }
  return (
    <div className="stopped" role="status">
      <strong>Stopped</strong>
      <p>AI clients cannot do anything on your phones.</p>
      {asking ? (
        <>
          <button onClick={() => setAsking(false)}>Stay stopped</button>
          <button onClick={() => set(false)}>Yes, allow actions</button>
        </>
      ) : (
        <button onClick={() => setAsking(true)}>Allow again...</button>
      )}
    </div>
  );
}
