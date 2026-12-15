import { useEffect, useState } from 'react';
import type { PageProps } from './App.js';

export function Connect({ run }: PageProps) {
  const [config, setConfig] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    void run(async () => setConfig(await window.phonepilot.mcpConfig()));
  }, [run]);
  const copy = () =>
    run(async () => {
      await window.phonepilot.copyMcpConfig();
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    });
  return (
    <>
      <ol>
        <li>Copy the settings below.</li>
        <li>Paste them into the MCP settings of your AI client, and restart it.</li>
        <li>Keep PhonePilot running. It may be closed to the taskbar corner.</li>
      </ol>
      <div className="row">
        <button className="primary" onClick={() => void copy()}>
          Copy settings
        </button>
        <span role="status">{copied && 'Copied.'}</span>
      </div>
      <pre>{config}</pre>
      <p className="muted">
        What tools return, such as screenshots and messages on the screen, goes to your AI client
        and its provider.
      </p>
    </>
  );
}
