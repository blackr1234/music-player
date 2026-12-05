/*
 * Keyboard shortcuts:
 *   Space            play / pause
 *   Left / Right     seek -/+ 5 seconds
 *   Shift + Left     previous song        Shift + Right   next song
 *   M                mute / unmute
 */
(function (app) {
  'use strict';

  const audioPlayer = app.audioPlayer;
  const SEEK_STEP_SECONDS = 5;

  function init() {
    document.addEventListener('keydown', handleKeyDown);
  }

  function handleKeyDown(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const isRangeFocused = event.target.matches('input[type="range"]');
    const isButtonOrInputFocused = event.target.closest('button, input, label');

    switch (event.code) {
      case 'Space':
        if (isButtonOrInputFocused) return; // let the focused control handle its own Space
        event.preventDefault();
        audioPlayer.togglePlayPause();
        break;
      case 'ArrowRight':
        if (isRangeFocused) return; // sliders use arrows themselves
        event.preventDefault();
        if (event.shiftKey) {
          audioPlayer.playNext();
        } else {
          audioPlayer.seekBySeconds(SEEK_STEP_SECONDS);
        }
        break;
      case 'ArrowLeft':
        if (isRangeFocused) return;
        event.preventDefault();
        if (event.shiftKey) {
          audioPlayer.playPrevious();
        } else {
          audioPlayer.seekBySeconds(-SEEK_STEP_SECONDS);
        }
        break;
      case 'KeyM':
        audioPlayer.toggleMute();
        break;
      default:
        break;
    }
  }

  app.keyboardShortcuts = { init };
})(window.MusicPlayer = window.MusicPlayer || {});
