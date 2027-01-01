import { unzip } from 'fflate';
import { identifyStems } from './identifyStems.js';
const playable = (name) =>
  !name
    .split(/[/\\]/)
    .some((p) => !p || p.startsWith('.') || p === '__MACOSX' || p.includes(':')) &&
  /\.(wav|aiff?|mp3|m4a|aac|flac|ogg|opus|webm)$/i.test(name);
export async function expandFiles(files) {
  const entries = [];
  const limit = 768 * 1024 * 1024;
  let size = 0,
    count = 0;
  function accept(name, bytes) {
    if (!playable(name)) return false;
    size += bytes;
    count++;
    return size <= limit && count <= 32;
  }
  for (const file of files) {
    const name = file.webkitRelativePath || file.name;
    if (/\.zip$/i.test(name)) {
      if (file.size > limit) throw Error('Choose a smaller ZIP.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const content = await new Promise((resolve, reject) =>
        unzip(bytes, { filter: (f) => accept(f.name, f.originalSize) }, (err, data) =>
          err ? reject(err) : resolve(data)
        )
      );
      for (const [path, data] of Object.entries(content))
        entries.push({ name: path, file: new File([data], path.split('/').pop()) });
    } else if (accept(name, file.size)) entries.push({ name, file });
    if (size > limit || count > 32) throw Error('Choose one song, up to 32 files and 768 MB.');
  }
  if (!entries.length) throw Error('No audio files found.');
  return entries;
}

const folder = (name) => name.split(/[/\\]/).slice(0, -1).join('/');
const plain = (name) =>
  name
    .split(/[/\\]/)
    .pop()
    .replace(/\.[^.]+$/, '');

/**
 * Sorts opened files into songs: [{ name, entries, slots }]. Files that together make the four
 * stems of a song become one song, with `slots` saying which file is which. Any other file is
 * a whole song. Files in different folders never belong to one song.
 */
export function songsIn(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = folder(entry.name);
    groups.set(key, [...(groups.get(key) || []), entry]);
  }
  const songs = [];
  for (const [key, group] of groups) {
    const { slots } = identifyStems(group.map((e) => e.name));
    const chosen = Object.values(slots);
    if (chosen.every((i) => i !== null)) {
      const vocals = plain(group[slots.vocals].name).replace(/[-_ .]*(vocals?|vox)$/i, '');
      songs.push({ name: key.split('/').pop() || vocals || 'Song', entries: group, slots });
    } else for (const e of group) songs.push({ name: plain(e.name), entries: [e], slots: null });
  }
  return songs;
}

/** Everything that was dropped on the page, folders opened, each file with its path. */
export async function droppedFiles(transfer) {
  // The list is emptied as soon as the drop event is over, so all of it is read here first.
  const roots = Array.from(transfer.items || [])
    .filter((item) => item.kind === 'file')
    .map((item) => item.webkitGetAsEntry?.() || item.getAsFile());
  const files = [];
  const open = async (entry) => {
    if (!entry) return;
    if (entry instanceof File) files.push(entry);
    else if (entry.isFile) {
      const file = await new Promise((done, fail) => entry.file(done, fail));
      const path = entry.fullPath.replace(/^\//, '');
      if (path !== file.name) Object.defineProperty(file, 'webkitRelativePath', { value: path });
      files.push(file);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      // A reader gives a folder in pieces, and an empty piece at the end.
      for (;;) {
        const piece = await new Promise((done, fail) => reader.readEntries(done, fail));
        if (!piece.length) break;
        for (const child of piece) await open(child);
      }
    }
  };
  for (const root of roots) await open(root);
  return files;
}

/**
 * Opens every file and ZIP that was dropped or chosen as songs. Each ZIP is opened by itself,
 * so that two ZIPs of stems with the same names stay two songs.
 */
export async function openSongs(files) {
  const zips = files.filter((f) => /\.zip$/i.test(f.name));
  const rest = files.filter((f) => !zips.includes(f));
  const songs = [];
  for (const zip of zips) {
    const found = songsIn(await expandFiles([zip]));
    const name = plain(zip.name);
    songs.push(...found.map((s) => (s.slots && found.length === 1 ? { ...s, name } : s)));
  }
  if (rest.length) {
    const playables = rest
      .map((file) => ({ name: file.webkitRelativePath || file.name, file }))
      .filter((e) => playable(e.name));
    if (playables.length > 32) throw Error('Choose up to 32 files at a time.');
    if (playables.some((e) => e.file.size > 768 * 1024 * 1024))
      throw Error('Each file can be up to 768 MB.');
    songs.push(...songsIn(playables));
  }
  if (!songs.length) throw Error('No audio files found.');
  return songs;
}
