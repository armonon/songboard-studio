// The shell's states for the pictures and the design checks, on the dev server:
// http://localhost:5173/src/studio-next/shell/bench.html?picture=<name>
import { createRoot } from 'react-dom/client';
import '../../fonts.css';
import '../mock/blocks.css';
import './shell.css';
import { pictureNode } from './pictures.jsx';

const name = new URLSearchParams(location.search).get('picture') || 'first-run';
pictureNode(name).then((node) => createRoot(document.getElementById('root')).render(node));
