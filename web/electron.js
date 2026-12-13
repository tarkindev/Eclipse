'use strict';

// What src/preload.js asks of Electron, answered by the browser. The web app
// bundles the very same preload, so `window.eclipse` is the same in both: one
// list of what the window can ask for, not two to keep alike.

const bridge = require('./bridge');
const { take, takeFolder, newRoot } = require('./host');

// A dropped folder arrives as a file that can't be read; its entry can. One
// drop's files count as being in one folder, as they would be on disk.
let dropRoot = null;
const droppedFolders = new Map(); // name -> entry, for the latest drop
window.addEventListener('drop', (e) => {
  dropRoot = newRoot();
  droppedFolders.clear();
  for (const item of (e.dataTransfer && e.dataTransfer.items) || []) {
    const entry = item.kind === 'file' && item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
    if (entry && entry.isDirectory) droppedFolders.set(entry.name, entry);
  }
}, true);

module.exports = {
  contextBridge: {
    exposeInMainWorld(name, api) { window[name] = api; },
  },
  ipcRenderer: {
    invoke: bridge.invoke,
    on: bridge.on,
    removeListener: bridge.off,
  },
  webUtils: {
    /** In the Windows app, where a dropped file is on disk. Here, the name Eclipse knows it by while the page is open. */
    getPathForFile(file) {
      const root = dropRoot || newRoot();
      const folder = droppedFolders.get(file.name);
      if (folder) return takeFolder(folder, root);
      return take([file], root)[0];
    },
  },
};
