/* Centre section: albums of the selected artist. Single-click (or Enter) plays a song. */
(function (app) {
  'use strict';

  const { createElement, restartAnimation } = app.dom;
  const { formatCount } = app.textUtils;

  const MAX_STAGGERED_ALBUMS = 12;

  const elements = {};
  const songRowsById = new Map();
  const albumCardsByAlbum = new Map();
  let handleSongActivated = function () {};
  let currentPlayingSong = null;
  let playingRow = null;
  let selectedRow = null;

  function init(options) {
    handleSongActivated = options.onSongActivated;
    elements.heading = document.querySelector('.album-panel__heading');
    elements.title = document.getElementById('album-panel-title');
    elements.meta = document.getElementById('album-panel-meta');
    elements.scroll = document.getElementById('album-scroll');
    elements.albumList = document.getElementById('album-list');
    showNothingSelected();
  }

  function showNothingSelected() {
    albumCardsByAlbum.clear();
    elements.title.textContent = 'Select an artist';
    elements.meta.textContent = '';
    resetRows();
    elements.albumList.replaceChildren(
      createElement('p', 'empty-hint', 'Click an artist to see their albums, then click a song to play it.')
    );
  }

  function showArtist(artist) {
    const songCount = artist.albums.reduce(function (total, album) { return total + album.songs.length; }, 0);
    elements.title.textContent = artist.name;
    elements.meta.textContent = formatCount(artist.albums.length, 'album') + ' · ' + formatCount(songCount, 'song');
    restartAnimation(elements.heading, 'is-entering');

    resetRows();
    albumCardsByAlbum.clear();
    const albumCards = artist.albums.map(createAlbumCard);
    elements.albumList.replaceChildren.apply(elements.albumList, albumCards);
    elements.scroll.scrollTop = 0;

    setPlayingSong(currentPlayingSong); // keep the highlight if the playing album is on screen
  }

  function resetRows() {
    songRowsById.clear();
    playingRow = null;
    selectedRow = null;
  }

  // ---------- Building albums and songs ----------

  function createAlbumCard(album, albumIndex) {
    const card = createElement('article', 'album-card fade-up');
    card.style.setProperty('--stagger-index', String(Math.min(albumIndex, MAX_STAGGERED_ALBUMS)));

    const coverWrapper = createElement('div', 'album-card__cover');
    coverWrapper.appendChild(app.coverArt.createCoverElement(album));
    card.appendChild(coverWrapper);

    const details = createElement('div', 'album-card__details');
    details.appendChild(createElement('h3', 'album-card__title', album.name));
    details.appendChild(createElement('p', 'album-card__meta', formatCount(album.songs.length, 'song')));

    albumCardsByAlbum.set(album, card);
    const songList = createElement('ol', 'song-list');
    album.songs.forEach(function (song, songIndex) {
      songList.appendChild(createSongRow(album, song, songIndex));
    });
    details.appendChild(songList);
    card.appendChild(details);

    return card;
  }

  function createSongRow(album, song, songIndex) {
    const row = createElement('li', 'song-row');
    row.tabIndex = 0;
    row.title = 'Play song';

    const indexCell = createElement('span', 'song-row__index');
    indexCell.appendChild(createElement('span', 'song-row__number', String(songIndex + 1)));
    const playingIcon = createElement('span', 'song-row__playing-icon');
    playingIcon.innerHTML = app.icons.play;
    indexCell.appendChild(playingIcon);

    row.appendChild(indexCell);
    row.appendChild(app.coverArt.createCoverElement(album, 'song-row__cover'));
    row.appendChild(createElement('span', 'song-row__title', song.title));
    row.appendChild(createElement('span', 'song-row__format', song.format));

    row.addEventListener('click', function () {
      selectRow(row);
      handleSongActivated(album.songs, songIndex);
    });
    row.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectRow(row);
        handleSongActivated(album.songs, songIndex);
      }
    });

    songRowsById.set(song.id, row);
    return row;
  }

  // ---------- Row state ----------

  function selectRow(row) {
    if (selectedRow) {
      selectedRow.classList.remove('is-selected');
      selectedRow.removeAttribute('aria-current');
    }
    selectedRow = row;
    row.classList.add('is-selected');
    row.setAttribute('aria-current', 'true');
  }

  /** Marks the row of the song being played (pass null to clear). */
  function setPlayingSong(song) {
    currentPlayingSong = song;
    if (playingRow) {
      playingRow.classList.remove('is-playing', 'is-selected');
      playingRow.removeAttribute('aria-current');
    }
    playingRow = song ? songRowsById.get(song.id) || null : null;
    selectedRow = playingRow;
    if (playingRow) {
      playingRow.classList.add('is-playing', 'is-selected');
      playingRow.setAttribute('aria-current', 'true');
    }
  }

  function scrollToAlbum(album) {
    const card = albumCardsByAlbum.get(album);
    if (card) card.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  app.albumPanel = { init, showArtist, showNothingSelected, setPlayingSong, scrollToAlbum };
})(window.MusicPlayer = window.MusicPlayer || {});
