const { contextBridge, ipcRenderer } = require("electron");

const READ_CHANNEL = "device-operate:clipboard-read-text";
const WRITE_CHANNEL = "device-operate:clipboard-write-text";

contextBridge.exposeInMainWorld("deviceOperate", {
  clipboard: {
    readText: () => ipcRenderer.invoke(READ_CHANNEL),
    writeText: (text) => ipcRenderer.invoke(WRITE_CHANNEL, String(text ?? ""))
  }
});
