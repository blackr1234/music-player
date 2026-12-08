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

  /**
   * Image used to theme the page. The real cover when there is one, otherwise the placeholder
   * gradient (same colours as .cover--placeholder) drawn onto a canvas, so songs without art
   * get the same theme transition.
   */
  function getThemeImageUrl(album) {
    const coverUrl = getCoverUrl(album);
    if (coverUrl) {
      return coverUrl;
    }
    if (!album.placeholderThemeUrl) {
      const hue = hashString(album.artistName + album.name) % 360;
      const size = 256;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext('2d');
      const gradient = context.createLinearGradient(0, 0, size, size); // 135deg, like the CSS
      gradient.addColorStop(0, 'hsl(' + hue + ', 55%, 42%)');
      gradient.addColorStop(1, 'hsl(' + (hue + 50) + ', 50%, 26%)');
      context.fillStyle = gradient;
      context.fillRect(0, 0, size, size);
      album.placeholderThemeUrl = canvas.toDataURL('image/png');
    }
    return album.placeholderThemeUrl;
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

  app.coverArt = { getCoverUrl, getThemeImageUrl, releaseCoverUrls, createCoverElement };
})(window.MusicPlayer = window.MusicPlayer || {});
