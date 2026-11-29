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
  testDiscord: () => ipcRenderer.invoke("discord:test"),
  login: () => ipcRenderer.invoke("auth:login"),
  loginWithCode: (code) => ipcRenderer.invoke("auth:code", code),
  logout: () => ipcRenderer.invoke("auth:logout"),
  openExternal: (url) => ipcRenderer.invoke("app:open-external", url),
  openData: () => ipcRenderer.invoke("app:open-data"),
  assetsStatus: () => ipcRenderer.invoke("assets:status"),
  openAssetsFolder: () => ipcRenderer.invoke("assets:open-folder"),
  openAssetsPortal: () => ipcRenderer.invoke("assets:portal"),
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
