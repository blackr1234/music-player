/*
 * Remembers the playback state in LocalStorage and restores it after the folder is loaded again:
 * current song (by its path below the root folder), position, repeat mode, shuffle and volume.
 * Everything is wrapped in try/catch: storage can be blocked (private windows, file:// quirks).
 */
(function (app) {
  'use strict';

  const STORAGE_KEY = 'folderMusicPlayer.playback.v1';
  const TIME_SAVE_INTERVAL_MILLISECONDS = 1000;

  const audioPlayer = app.audioPlayer;

  let state = {};
  let isTimeSavingPaused = false; // while a restored song is still seeking to its saved position
  let lastTimeSaveAt = 0;
  let latestTime = 0;
  let hasSong = false;

  function readStorage() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (error) {
      return {};
    }
  }

  function writeStorage() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (error) {
      // storage unavailable or full: playback keeps working, just without memory
    }
  }

  function update(changes) {
    Object.assign(state, changes);
    writeStorage();
  }

  /** Applies the remembered volume, shuffle and repeat mode. Call before the player panel renders. */
  function restoreSettings() {
    state = readStorage();
    if (typeof state.volume === 'number' && Number.isFinite(state.volume)) {
      audioPlayer.restoreVolume(state.volume, state.isMuted === true);
    }
    if (typeof state.isShuffleOn === 'boolean' || typeof state.repeatMode === 'string') {
      audioPlayer.setModes(state.isShuffleOn === true, state.repeatMode);
    }
  }

  /** The remembered song, if it exists in this library. Returns { song, time } or null. */
  function findSavedSong(library) {
    if (typeof state.songPath !== 'string') {
      return null;
    }
    for (const artist of library.artists) {
      for (const album of artist.albums) {
        const song = album.songs.find(function (item) { return item.path === state.songPath; });
        if (song) {
          const time = typeof state.time === 'number' && state.time > 0 ? state.time : 0;
          return { song: song, time: time };
        }
      }
    }
    return null;
  }

  function saveTimeNow() {
    if (hasSong && !isTimeSavingPaused) {
      update({ time: latestTime });
    }
  }

  function bindSaving() {
    audioPlayer.on('songchange', function (song) {
      // A null song only happens when a new library replaces the old one: keep what was saved.
      if (!song) return;
      hasSong = true;
      latestTime = 0;
      // While restoring, the saved position must survive until the song has seeked to it.
      update(isTimeSavingPaused ? { songPath: song.path } : { songPath: song.path, time: 0 });
    });
    audioPlayer.on('timeupdate', function (timeState) {
      latestTime = timeState.currentTime;
      const now = Date.now();
      if (now - lastTimeSaveAt >= TIME_SAVE_INTERVAL_MILLISECONDS) {
        lastTimeSaveAt = now;
        saveTimeNow();
      }
    });
    audioPlayer.on('playstatechange', function (isPlaying) {
      if (!isPlaying) saveTimeNow();
    });
    audioPlayer.on('modechange', function (modeState) {
      update({ isShuffleOn: modeState.isShuffleOn, repeatMode: modeState.repeatMode });
    });
    audioPlayer.on('volumechange', function (volumeState) {
      update({ volume: volumeState.volume, isMuted: volumeState.isMuted });
    });
    window.addEventListener('pagehide', saveTimeNow);
  }

  /** Call before replacing the library: stopping the old song must not overwrite the saved position. */
  function pauseTimeSaving() {
    isTimeSavingPaused = true;
    hasSong = false;
    latestTime = 0;
  }
  function resumeTimeSaving() { isTimeSavingPaused = false; }

  function init() {
    restoreSettings();
    bindSaving();
  }

  app.playbackStorage = { init, findSavedSong, pauseTimeSaving, resumeTimeSaving };
})(window.MusicPlayer = window.MusicPlayer || {});
