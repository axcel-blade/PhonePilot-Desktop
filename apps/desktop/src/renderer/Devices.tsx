import { useEffect, useState } from 'react';
import type { PairingCode, PairingStatus, Phone } from '../shared/api.js';
import type { PageProps } from './App.js';
import { message } from './hooks.js';

const LINKS = { usb: 'USB', wifi: 'Wi-Fi', bluetooth: 'Bluetooth', mock: 'Pretend connection' };

export function Devices({ state, run }: PageProps) {
  const [pairing, setPairing] = useState(false);
  if (pairing) return <Pairing onDone={() => setPairing(false)} />;
  return (
    <>
      {state.problem !== undefined && <p className="note error">{state.problem}</p>}
      {state.phones.length === 0 && (
        <p>No phones yet. Install the PhonePilot app on your phone, then pair it here.</p>
      )}
      {state.phones.map((phone) => (
        <PhoneCard key={phone.id} phone={phone} run={run} />
      ))}
      <button className="primary" disabled={state.mock} onClick={() => setPairing(true)}>
        Pair a phone
      </button>
      <details>
        <summary>Connection details</summary>
        <ul>
          {state.notices.map((notice, index) => (
            <li key={index}>{notice}</li>
          ))}
        </ul>
        <button onClick={() => void run(() => window.phonepilot.openTransferFolder())}>
          Open the transfer folder
        </button>
      </details>
    </>
  );
}

function status(phone: Phone): string {
  if (phone.stoppedOnPhone) return 'STOP was pressed on the phone. Lift it there.';
  if (phone.state === 'unauthorized') return 'Unlock the phone and allow USB debugging.';
  if (phone.state === 'offline') return 'Not connected';
  const others = phone.otherTransports.map((link) => LINKS[link]).join(', ');
  return `Connected over ${LINKS[phone.transport]}${others ? `. Also available: ${others}` : ''}`;
}

function PhoneCard({ phone, run }: { phone: Phone; run: PageProps['run'] }) {
  const [unpairing, setUnpairing] = useState(false);
  const [busy, setBusy] = useState(false);
  const api = window.phonepilot;
  const mirror = async () => {
    setBusy(true);
    await run(() => (phone.mirroring ? api.stopMirror(phone.id) : api.startMirror(phone.id)));
    setBusy(false);
  };
  return (
    <section className="card">
      <h2>
        <span className={`dot ${phone.state === 'ready' && !phone.stoppedOnPhone ? 'on' : ''}`} />
        {phone.name}
      </h2>
      <p>{status(phone)}</p>
      {!phone.paired && phone.transport !== 'mock' && (
        <p className="muted">Uses debugging only. Pair the PhonePilot app for more features.</p>
      )}
      <div className="row">
        <button
          disabled={busy || (!phone.mirroring && phone.mirrorProblem !== undefined)}
          onClick={() => void mirror()}
        >
          {busy ? 'Opening...' : phone.mirroring ? 'Stop mirroring' : 'Mirror the screen'}
        </button>
        {phone.paired && !unpairing && <button onClick={() => setUnpairing(true)}>Unpair</button>}
      </div>
      {!phone.mirroring && phone.state === 'ready' && phone.mirrorProblem !== undefined && (
        <p className="muted">{phone.mirrorProblem}</p>
      )}
      {unpairing && (
        <div className="row" role="group" aria-label="Unpair">
          <span>Unpair {phone.name}?</span>
          <button onClick={() => setUnpairing(false)}>Keep</button>
          <button className="danger" onClick={() => void run(() => api.unpair(phone.id))}>
            Unpair
          </button>
        </div>
      )}
    </section>
  );
}

function Pairing({ onDone }: { onDone: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [code, setCode] = useState<PairingCode>();
  const [status, setStatus] = useState<PairingStatus>({ state: 'waiting' });
  const [problem, setProblem] = useState<string>();

  useEffect(() => {
    const api = window.phonepilot;
    let timer: ReturnType<typeof setInterval> | undefined;
    let ended = false;
    void (async () => {
      try {
        const next = await api.beginPairing();
        // React may already have closed this screen again.
        if (ended as boolean) return;
        setCode(next);
        setStatus({ state: 'waiting' });
        timer = setInterval(
          () => void api.pairingStatus().then((now) => !ended && setStatus(now)),
          1000,
        );
      } catch (error) {
        setProblem(message(error));
      }
    })();
    return () => {
      ended = true;
      clearInterval(timer);
      void api.cancelPairing();
    };
  }, [attempt]);

  if (problem !== undefined) return <p className="note error">{problem}</p>;
  if (status.state === 'paired') {
    return (
      <>
        <p className="note">Paired with {status.name}.</p>
        <button className="primary" onClick={onDone}>
          Done
        </button>
      </>
    );
  }
  return (
    <>
      <p>
        In the PhonePilot app on your phone, tap <strong>Pair with a PC</strong> and scan this code.
        Connect by USB, the same Wi-Fi, or Bluetooth.
      </p>
      {status.state === 'idle' ? (
        <div className="row">
          <p>This code has expired.</p>
          <button onClick={() => setAttempt(attempt + 1)}>Show a new code</button>
        </div>
      ) : (
        code && <img className="qr" src={code.image} alt="Pairing QR code" />
      )}
      <p className="muted">The code works once, for two minutes. Do not share it.</p>
      <button onClick={onDone}>Cancel</button>
    </>
  );
}
