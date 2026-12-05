/* Hooks into the browser's media controls (media keys, lock screen, OS now-playing widget). */
(function (app) {
  'use strict';

  const audioPlayer = app.audioPlayer;

  function isSupported() {
    return 'mediaSession' in navigator && typeof MediaMetadata !== 'undefined';
  }

  function setActionHandlerSafely(actionName, handler) {
    try {
      navigator.mediaSession.setActionHandler(actionName, handler);
    } catch (error) {
      // This browser does not support that action; ignore it.
    }
  }

  function init() {
    if (!isSupported()) {
      return;
    }
    setActionHandlerSafely('play', audioPlayer.play);
    setActionHandlerSafely('pause', audioPlayer.pause);
    setActionHandlerSafely('previoustrack', audioPlayer.playPrevious);
    setActionHandlerSafely('nexttrack', audioPlayer.playNext);
    setActionHandlerSafely('seekto', function (details) { audioPlayer.seekToSeconds(details.seekTime); });
  }

  function showSong(song) {
    if (!isSupported()) {
      return;
    }
    if (!song) {
      navigator.mediaSession.metadata = null;
      return;
    }
    const coverUrl = app.coverArt.getCoverUrl(song.album);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.title,
      artist: song.album.artistName,
      album: song.album.name,
      artwork: coverUrl ? [{ src: coverUrl }] : []
    });
  }

  app.mediaSession = { init, showSong };
})(window.MusicPlayer = window.MusicPlayer || {});
