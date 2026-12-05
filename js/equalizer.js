/* Ten-band equalizer UI and persistent settings. */
(function (app) {
  'use strict';
  const STORAGE_KEY = 'folder-music-player.eq.v1';
  const FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const labels = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
  const values = loadSettings();
  let panel;
  let bands;

  function loadSettings() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      return FREQUENCIES.map(function (_, index) {
        const value = Number(parsed[index]);
        return Number.isFinite(value) ? Math.max(-20, Math.min(20, value)) : 0;
      });
    } catch (error) { return FREQUENCIES.map(function () { return 0; }); }
  }
  function saveSettings() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(values)); } catch (error) {} }
  function render() {
    bands.replaceChildren();
    FREQUENCIES.forEach(function (frequency, index) {
      const item = document.createElement('label');
      item.className = 'equalizer__band';
      const value = document.createElement('output');
      value.className = 'equalizer__value';
      value.textContent = (values[index] > 0 ? '+' : '') + values[index] + ' dB';
      const slider = document.createElement('input');
      slider.type = 'range'; slider.min = '-20'; slider.max = '20'; slider.step = '1'; slider.value = String(values[index]);
      slider.className = 'equalizer__slider'; slider.setAttribute('aria-label', frequency + ' Hz');
      slider.addEventListener('input', function () {
        values[index] = Number(slider.value);
        value.textContent = (values[index] > 0 ? '+' : '') + values[index] + ' dB';
        app.audioPlayer.setEqualizerBand(index, values[index]); saveSettings();
      });
      const frequencyLabel = document.createElement('span');
      frequencyLabel.className = 'equalizer__frequency'; frequencyLabel.textContent = labels[index] + ' Hz';
      item.append(value, slider, frequencyLabel); bands.appendChild(item);
      app.audioPlayer.setEqualizerBand(index, values[index]);
    });
  }
  function setOpen(isOpen) {
    panel.classList.toggle('is-open', isOpen);
    panel.setAttribute('aria-hidden', String(!isOpen));
    document.getElementById('app').classList.toggle('app--equalizer-open', isOpen);
  }
  function init() {
    panel = document.getElementById('equalizer-panel');
    bands = document.getElementById('equalizer-bands');
    render();
    document.getElementById('equalizer-button').addEventListener('click', function () { setOpen(true); });
    document.getElementById('equalizer-close').addEventListener('click', function () { setOpen(false); });
    document.getElementById('equalizer-reset').addEventListener('click', function () {
      values.fill(0); render(); saveSettings();
    });
    panel.addEventListener('click', function (event) { if (event.target === panel) setOpen(false); });
    document.addEventListener('keydown', function (event) { if (event.key === 'Escape') setOpen(false); });
  }
  app.equalizer = { init };
})(window.MusicPlayer = window.MusicPlayer || {});
