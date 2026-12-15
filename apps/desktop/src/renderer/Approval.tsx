import { useEffect, useState } from 'react';
import type { PendingApproval } from '../shared/api.js';
import { details, TITLES } from './actions.js';

/** Shows one exact action. No answer means no: core stops waiting after 60 seconds. */
export function Approval() {
  const [request, setRequest] = useState<PendingApproval>();

  useEffect(() => {
    const refresh = () => void window.approvals.current().then(setRequest);
    window.approvals.onChange(refresh);
    refresh();
  }, []);

  // The key starts the countdown and the pause before Allow again for every new request.
  return request ? <Question key={request.id} request={request} /> : null;
}

function Question({ request }: { request: PendingApproval }) {
  const [seconds, setSeconds] = useState(Math.ceil(request.remainingMs / 1000));
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    const end = Date.now() + request.remainingMs;
    const tick = setInterval(
      () => setSeconds(Math.max(0, Math.ceil((end - Date.now()) / 1000))),
      250,
    );
    // So that a click meant for something else cannot approve a popup that just appeared.
    const settle = setTimeout(() => setSettled(true), 1000);
    return () => {
      clearInterval(tick);
      clearTimeout(settle);
    };
  }, [request.remainingMs]);

  const answer = (allow: boolean) => void window.approvals.answer(request.id, allow);
  return (
    <main className="approval">
      <p className="muted">An AI client wants to do this on {request.deviceName}:</p>
      <h1>{TITLES[request.tool]}</h1>
      <dl className="details">
        {details(request.params).map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value === '' ? <em>(empty)</em> : value}</dd>
          </div>
        ))}
      </dl>
      <p className="muted" role="timer">
        Denied automatically in {seconds} s.
        {request.waiting > 0 && ` ${request.waiting} more waiting.`}
      </p>
      <div className="answers">
        <button onClick={() => answer(false)}>Deny</button>
        <button className="primary" disabled={!settled} onClick={() => answer(true)}>
          Allow once
        </button>
      </div>
    </main>
  );
}
