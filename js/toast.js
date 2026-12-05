/* Small transient message at the bottom of the page. */
(function (app) {
  'use strict';

  const VISIBLE_MILLISECONDS = 3500;

  let toastElement = null;
  let hideTimerId = null;

  function init() {
    toastElement = document.getElementById('toast');
  }

  function show(message) {
    toastElement.textContent = message;
    toastElement.classList.add('is-visible');
    clearTimeout(hideTimerId);
    hideTimerId = setTimeout(function () {
      toastElement.classList.remove('is-visible');
    }, VISIBLE_MILLISECONDS);
  }

  app.toast = { init, show };
})(window.MusicPlayer = window.MusicPlayer || {});
