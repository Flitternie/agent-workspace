import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles.css';
import { watchStalls } from './stall-log';
// Copying a selection with an equation in it gives its TeX ($…$ inline, $$…$$ displayed), not the glyphs
// (a handler on the document, so it is installed here, in the page, not where the equations are rendered).
import 'katex/contrib/copy-tex';

// Long frames are noted (logs/stalls.jsonl), to find what makes the window freeze.
watchStalls();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
