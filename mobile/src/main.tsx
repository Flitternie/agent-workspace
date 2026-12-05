import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { applyTheme } from './theme';

// The chosen look, before anything shows.
applyTheme();

createRoot(document.getElementById('root')!).render(<App />);
// Notifications need the service worker in place (registered again when turned on).
if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => {});
