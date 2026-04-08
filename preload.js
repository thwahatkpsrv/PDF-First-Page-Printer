const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("printerApp", {
  chooseFolder: () => ipcRenderer.invoke("choose-folder"),
  getPrinters: () => ipcRenderer.invoke("get-printers"),
  printFirstPages: (payload) => ipcRenderer.invoke("print-first-pages", payload),
  onPrintProgress: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("print-progress", listener);

    return () => {
      ipcRenderer.removeListener("print-progress", listener);
    };
  }
});
