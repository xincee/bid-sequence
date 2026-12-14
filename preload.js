const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = async (ch, ...a) => {
  const r = await ipcRenderer.invoke(ch, ...a);
  if (!r || typeof r !== 'object') throw new Error(`IPC ${ch} 无响应`);
  if (!r.ok) throw new Error(r.error || '未知错误');
  return r.data;
};
contextBridge.exposeInMainWorld('api', {
  call,
  pathOf: file => {
    try { return file ? webUtils.getPathForFile(file) : ''; }
    catch { return ''; }
  },
});
