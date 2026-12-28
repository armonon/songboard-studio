// The instrument bench on its own, for the dev server:
// http://localhost:5173/src/studio-next/instruments/bench.html
import { createRoot } from 'react-dom/client';
import InstrumentsBenchPage from './InstrumentsBenchPage.jsx';

createRoot(document.getElementById('root')).render(<InstrumentsBenchPage />);
