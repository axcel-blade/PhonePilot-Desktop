import { useEffect, useState } from 'react';
import type { LogEntry } from '../shared/api.js';
import { details, TITLES } from './actions.js';

const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' });

export function Activity() {
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<LogEntry[]>([]);

  useEffect(() => {
    let current = true;
    const load = () =>
      void window.phonepilot.log(query).then((found) => {
        if (current) setEntries(found.reverse());
      });
    load();
    const timer = setInterval(load, 3000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [query]);

  return (
    <>
      <p>
        What AI clients did or tried. Typed text and messages are never stored, only their length.
        Phone numbers, file names and app names are.
      </p>
      <input
        type="search"
        aria-label="Search the log"
        placeholder="Search, for example send_sms or app_blocked"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {entries.length === 0 ? (
        <p>{query ? 'Nothing matches.' : 'Nothing yet.'}</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Action</th>
                <th>Details</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry, index) => (
                <tr key={`${entry.time}-${entries.length - index}`}>
                  <td className="nowrap">{time.format(new Date(entry.time))}</td>
                  <td title={entry.tool}>
                    {(TITLES as Record<string, string>)[entry.tool] ?? entry.tool}
                  </td>
                  <td>
                    {details(entry.params)
                      .map(({ label, value }) => `${label}: ${value}`)
                      .join(', ')}
                  </td>
                  <td className={entry.outcome === 'ok' ? '' : 'failed'}>
                    {entry.outcome === 'ok' ? 'Done' : entry.outcome.replaceAll('_', ' ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
