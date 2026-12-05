/*
 * Album art. Only the image file sitting next to the songs is used (cover.jpg, folder.png, ...).
 * Art embedded inside FLAC/MP3 files is deliberately never read.
 */
(function (app) {
  'use strict';

  const { createElement } = app.dom;
  const { hashString } = app.textUtils;

  /** Creates the blob URL on first use and caches it on the album. */
  function getCoverUrl(album) {
    if (!album.coverFile) {
      return null;
    }
    if (!album.coverUrl) {
      album.coverUrl = URL.createObjectURL(album.coverFile);
    }
    return album.coverUrl;
  }

  function releaseCoverUrls(library) {
    library.artists.forEach(function (artist) {
      artist.albums.forEach(function (album) {
        if (album.coverUrl) {
          URL.revokeObjectURL(album.coverUrl);
          album.coverUrl = null;
        }
      });
    });
  }

  /** Returns a square element: the album image, or a coloured placeholder when there is none. */
  function createCoverElement(album, extraClassName) {
    const className = 'cover' + (extraClassName ? ' ' + extraClassName : '');
    const coverUrl = getCoverUrl(album);

    if (coverUrl) {
      const container = createElement('div', className);
      const image = createElement('img', 'cover__image');
      image.src = coverUrl;
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.draggable = false;
      container.appendChild(image);
      return container;
    }

    const placeholder = createElement('div', className + ' cover--placeholder');
    placeholder.style.setProperty('--cover-hue', String(hashString(album.artistName + album.name) % 360));
    const note = createElement('span', 'cover__note');
    note.innerHTML = app.icons.musicNote;
    placeholder.appendChild(note);
    return placeholder;
  }

  app.coverArt = { getCoverUrl, releaseCoverUrls, createCoverElement };
})(window.MusicPlayer = window.MusicPlayer || {});
