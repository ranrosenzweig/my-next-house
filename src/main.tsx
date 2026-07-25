import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './ui/App';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { STORAGE_KEY } from './ui/useConfig';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary storageKey={STORAGE_KEY}>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
