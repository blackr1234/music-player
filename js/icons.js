/* SVG icon markup (Material-style 24x24 paths). Elements with data-icon="name" get filled in at startup. */
(function (app) {
  'use strict';

  function createIcon(pathData) {
    return '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">' +
      '<path d="' + pathData + '"/></svg>';
  }

  const icons = {
    play: createIcon('M8 5v14l11-7z'),
    pause: createIcon('M6 5h4v14H6zM14 5h4v14h-4z'),
    next: createIcon('M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z'),
    previous: createIcon('M6 6h2v12H6zM9.5 12l8.5 6V6z'),
    shuffle: createIcon('M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z'),
    equalizer: createIcon('M4 4v16h2V4H4zm7 4v12h2V8h-2zm7-4v16h2V4h-2zM2 9h6v2H2V9zm7 5h6v2H9v-2zm7-7h6v2h-6V7z'),
    repeat: createIcon('M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z'),
    repeatOff: createIcon('M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z M4 4l16 16'),
    repeatAll: createIcon('M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z'),
    repeatArtist: createIcon('M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z M12 8.2a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2zm-3.7 8.1c.3-1.7 1.7-2.7 3.7-2.7s3.4 1 3.7 2.7H8.3z'),
    repeatAlbum: createIcon('M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z M9 8h6v7H9z'),
    repeatSong: createIcon('M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z M11 9h1.5v5.5H11V11h-1V9.9h1z'),
    close: createIcon('M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z'),
    volume: createIcon('M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z'),
    volumeMuted: createIcon('M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z'),
    musicNote: createIcon('M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z'),
    folder: createIcon('M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z')
  };

  function applyToDocument() {
    document.querySelectorAll('[data-icon]').forEach(function (element) {
      element.innerHTML = icons[element.dataset.icon] || '';
    });
  }

  icons.applyToDocument = applyToDocument;
  app.icons = icons;
})(window.MusicPlayer = window.MusicPlayer || {});
