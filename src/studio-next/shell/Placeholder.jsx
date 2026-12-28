// A place that is not built yet: the frame, and one line that says so.
import { ActionBar, Header, TabStrip } from './Frame.jsx';
import { W } from './words.js';

export function Placeholder({ place, line, header, bar, notice, overlay }) {
  return (
    <div className="sb">
      <div className="sb-frame" inert={overlay ? '' : undefined}>
        <Header place={place} {...header} />
        {notice}
        <main className="sb-main">
          <div className="sb-notbuilt">
            <h1>{line}</h1>
          </div>
        </main>
        <ActionBar transport="history" status={W.ready} {...bar} />
        <TabStrip place={place} host={header.host} />
      </div>
      {overlay}
    </div>
  );
}
