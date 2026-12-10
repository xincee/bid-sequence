const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = async (ch, ...a) => {
  const r = await ipcRenderer.invoke(ch, ...a);
  if (!r.ok) throw new Error(r.error);
  return r.data;
};
contextBridge.exposeInMainWorld('api', {
  call,
  pathOf: file => webUtils.getPathForFile(file),
});
