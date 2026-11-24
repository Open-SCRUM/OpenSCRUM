import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App.tsx';
import { reportErrors } from './errors.ts';
import { initI18n } from './i18n/index.ts';
import { reloadOnStaleChunk } from './lib/chunk-reload.ts';
import './index.css';

// Errors in the page are noted for the operator dashboard, from the very start.
reportErrors(window);

// A tab left open across a release reloads once when a code chunk it asks for has gone.
reloadOnStaleChunk(window, {
  storage: () => sessionStorage,
  reload: () => location.reload(),
});

// The first thing drawn is already in the person's language, so nothing flashes in English.
await initI18n();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
