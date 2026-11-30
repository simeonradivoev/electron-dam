/** Preloaded into Electron by tests, records messages instead of showing them */
const { app, dialog } = require('electron');

globalThis.shownMessages = [];
app.whenReady().then(() => {
  dialog.showMessageBox = async (options) => {
    globalThis.shownMessages.push(options);
    return { response: 0, checkboxChecked: false };
  };
});
