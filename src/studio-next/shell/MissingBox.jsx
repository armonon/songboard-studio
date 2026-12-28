// "Find missing files": each take whose recording is not on this device, and a file for it.
import { useState } from 'react';
import { FileButton } from './BringIn.jsx';
import { Box } from './overlays.jsx';
import { Data } from './ui.jsx';
import { W, fill } from './words.js';

export function MissingBox({ list, onFile, onClose }) {
  const [failed, setFailed] = useState(null);
  return (
    <Box title={W.findFiles} onClose={onClose}>
      <p>{W.missingList}</p>
      {failed && (
        <p role="alert" className="sb-warn">
          <Data>{failed}</Data> {W.fileFailed}
        </p>
      )}
      {list.map((item) => (
        <div key={item.id} className="sb-row">
          <Data>{fill(W.missingOf, item.track, item.take)}</Data>
          <FileButton
            multiple={false}
            onFiles={async ([file]) => setFailed((await onFile(item.id, file)) ? null : file.name)}
          >
            {W.chooseFile}
          </FileButton>
        </div>
      ))}
    </Box>
  );
}
