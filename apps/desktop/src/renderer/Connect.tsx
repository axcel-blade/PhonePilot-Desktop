import { useEffect, useState } from 'react';
import type { AiClient } from '../shared/api.js';
import type { PageProps } from './App.js';

const STATUS: Record<AiClient['status'], string> = {
  connected: 'Connected',
  outdated: 'Connected to another copy of PhonePilot',
  disconnected: 'Not connected',
  problem: 'Cannot be connected automatically',
};

export function Connect({ run }: PageProps) {
  const api = window.phonepilot;
  const [clients, setClients] = useState<AiClient[]>();
  const [config, setConfig] = useState('');
  const [copied, setCopied] = useState(false);
  const [changed, setChanged] = useState('');
  useEffect(() => {
    void run(async () => {
      setConfig(await window.phonepilot.mcpConfig());
      setClients(await window.phonepilot.aiClients());
    });
  }, [run]);
  const connect = ({ id, name }: AiClient) =>
    run(async () => {
      setChanged('');
      setClients(await api.connectClient(id));
      setChanged(`${name} is connected. Close it completely and open it again to use PhonePilot.`);
    });
  const disconnect = ({ id, name }: AiClient) =>
    run(async () => {
      setChanged('');
      setClients(await api.disconnectClient(id));
      setChanged(
        `${name} is disconnected. A chat that is already open may keep it until you close it.`,
      );
    });
  const copy = () =>
    run(async () => {
      await api.copyMcpConfig();
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    });
  return (
    <>
      <p>
        These AI apps are on your PC. Press <strong>Connect</strong> to let one use your phone, and
        keep PhonePilot running. It may be closed to the taskbar corner.
      </p>
      <div role="status">{changed !== '' && <p className="note">{changed}</p>}</div>
      <section className="card" aria-label="AI apps on this PC">
        {clients === undefined && <p>Looking for AI apps...</p>}
        {clients?.length === 0 && (
          <p>No AI app that PhonePilot knows was found. Use the settings below instead.</p>
        )}
        {clients?.map((client) => (
          <div key={client.id} className="setting client">
            <div>
              <h2>
                <span className={client.status === 'connected' ? 'dot on' : 'dot'} aria-hidden />
                {client.name}
              </h2>
              <p className="muted">{STATUS[client.status]}</p>
              {client.problem !== undefined && <p className="muted">{client.problem}</p>}
            </div>
            {client.status === 'connected' && (
              <button
                aria-label={`Disconnect ${client.name}`}
                onClick={() => void disconnect(client)}
              >
                Disconnect
              </button>
            )}
            {(client.status === 'disconnected' || client.status === 'outdated') && (
              <button
                className="primary"
                aria-label={`Connect ${client.name}`}
                onClick={() => void connect(client)}
              >
                {client.status === 'outdated' ? 'Connect to this copy' : 'Connect'}
              </button>
            )}
          </div>
        ))}
      </section>
      <p className="muted">
        What tools return, such as screenshots and messages on the screen, goes to your AI app and
        its provider. PhonePilot only changes its own entry in the settings of an AI app, and keeps
        a copy of the old file next to it.
      </p>
      <details>
        <summary>Connect another AI app by hand</summary>
        <p>Copy these settings into the MCP settings of the AI app, then restart it.</p>
        <div className="row">
          <button onClick={() => void copy()}>Copy settings</button>
          <span role="status">{copied && 'Copied.'}</span>
        </div>
        <pre>{config}</pre>
      </details>
    </>
  );
}
