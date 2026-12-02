/**
 * Мост между окном и main-процессом. Рендерер не имеет доступа к Node.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  getConfig: () => ipcRenderer.invoke("config:get"),
  saveConfig: (patch) => ipcRenderer.invoke("config:save", patch),
  start: () => ipcRenderer.invoke("presence:start"),
  stop: () => ipcRenderer.invoke("presence:stop"),
  getState: () => ipcRenderer.invoke("presence:state"),
  login: () => ipcRenderer.invoke("auth:login"),
  loginWithCode: (code) => ipcRenderer.invoke("auth:code", code),
  logout: () => ipcRenderer.invoke("auth:logout"),
  openExternal: (url) => ipcRenderer.invoke("app:open-external", url),
  openData: () => ipcRenderer.invoke("app:open-data"),
  checkUpdates: () => ipcRenderer.invoke("app:check-updates"),
  installUpdate: () => ipcRenderer.invoke("app:install-update"),
  onUpdateProgress: (handler) => {
    const listener = (_event, progress) => handler(progress);
    ipcRenderer.on("update-progress", listener);
    return () => ipcRenderer.removeListener("update-progress", listener);
  },
  onState: (handler) => {
    const listener = (_event, state) => handler(state);
    ipcRenderer.on("state", listener);
    return () => ipcRenderer.removeListener("state", listener);
  },
  onLog: (handler) => {
    const listener = (_event, message) => handler(message);
    ipcRenderer.on("log", listener);
    return () => ipcRenderer.removeListener("log", listener);
  },
});
