import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import './index.css';
import './ui.css';
import { startPeriodicCacheTrim } from './lib/cacheCleanup';
import { startCrashLog } from './lib/crashLog';

startCrashLog();
startPeriodicCacheTrim();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
