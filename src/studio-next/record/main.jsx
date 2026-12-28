// Record's states for the pictures and the design checks, on the dev server:
// http://localhost:5173/src/studio-next/record/bench.html?picture=<name>
// ?picture=real_<state> draws the screen itself over a scripted recorder.
import { createRoot } from 'react-dom/client';
import '../../fonts.css';
import '../mock/blocks.css';
import '../shell/shell.css';
import { pictureNode } from './pictures.jsx';

const name = new URLSearchParams(location.search).get('picture') || 'record_empty';
pictureNode(name).then((node) => createRoot(document.getElementById('root')).render(node));
