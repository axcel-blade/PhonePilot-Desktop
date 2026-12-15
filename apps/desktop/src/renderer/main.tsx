import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Api, ApprovalApi } from '../shared/api.js';
import { App } from './App.js';
import { Approval } from './Approval.js';
import './styles.css';

declare global {
  interface Window {
    phonepilot: Api;
    approvals: ApprovalApi;
  }
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>{location.hash === '#approval' ? <Approval /> : <App />}</StrictMode>,
  );
}
