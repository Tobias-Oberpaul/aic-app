'use strict';
// The renderer's only door to the main process (window.aic). No Node APIs leak.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('aic', {
  getState: () => ipcRenderer.invoke('aic:getState'),
  checkReleases: () => ipcRenderer.invoke('aic:checkReleases'),
  applyAppUpdate: (version) => ipcRenderer.invoke('aic:applyAppUpdate', version),
  restartForAppUpdate: (version) => ipcRenderer.invoke('aic:restartForAppUpdate', version),
  installFirmwareUpdate: (version, source) => ipcRenderer.invoke('aic:installFirmwareUpdate', version, source),
  onState: (fn) => {
    const listener = (_e, s) => fn(s);
    ipcRenderer.on('aic:state', listener);
    return () => ipcRenderer.removeListener('aic:state', listener);
  },
  setSettings: (payload) => ipcRenderer.invoke('aic:setSettings', payload),
  resetSettings: () => ipcRenderer.invoke('aic:resetSettings'),
  command: (name) => ipcRenderer.invoke('aic:command', name),
  hooks: (action) => ipcRenderer.invoke('aic:hooks', action),
  getPolicy: () => ipcRenderer.invoke('aic:getPolicy'),
  setPolicy: (policy) => ipcRenderer.invoke('aic:setPolicy', policy),
  getApp: () => ipcRenderer.invoke('aic:getApp'),
  setOpenAtLogin: (on) => ipcRenderer.invoke('aic:setOpenAtLogin', on),
  selectVoiceChat: (key) => ipcRenderer.invoke('aic:selectVoiceChat', key),
  getConfig: () => ipcRenderer.invoke('aic:getConfig'),
  downloadWhisperModel: () => ipcRenderer.invoke('aic:downloadWhisperModel'),
  cancelWhisperDownload: () => ipcRenderer.invoke('aic:cancelWhisperDownload'),
  setConfig: (next) => ipcRenderer.invoke('aic:setConfig', next),
  pickFolder: (current) => ipcRenderer.invoke('aic:pickFolder', current),
  pickFirmware: () => ipcRenderer.invoke('aic:pickFirmware'),
  updateFirmware: (file) => ipcRenderer.invoke('aic:updateFirmware', file),
});
