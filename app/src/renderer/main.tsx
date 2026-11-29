import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './theme-chatgpt.css';
// Copying a selection with an equation in it gives its TeX ($…$ inline, $$…$$ displayed), not the glyphs
// (a handler on the document, so it is installed here, in the page, not where the equations are rendered).
import 'katex/contrib/copy-tex';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
