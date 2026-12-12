import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BookingPage } from './booking';
import { ManagePage } from './manage';
import { Frame } from './frame';
import './styles.css';

/** Two pages: /{clinic} to book, /manage#t=… to view or cancel (the token stays in the fragment, out of logs). */
function App() {
  const path = window.location.pathname.replace(/\/+$/, '');
  if (path === '/manage') return <ManagePage />;
  const slug = path.split('/').filter(Boolean)[0];
  if (!slug)
    return (
      <Frame>
        <p className="text-slate-700">Open the booking link your clinic shared with you.</p>
      </Frame>
    );
  return <BookingPage slug={decodeURIComponent(slug)} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
