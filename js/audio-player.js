/*
 * Playback engine: queue, shuffle, repeat and the <audio> element. Contains no UI code.
 *
 * Events (subscribe with audioPlayer.on):
 *   songchange(song | null)   playstatechange(isPlaying)   timeupdate({ currentTime, duration })
 *   modechange({ isShuffleOn, repeatMode })   volumechange({ volume, isMuted })   playbackerror(song)
 */
(function (app) {
  'use strict';

  const REPEAT_MODES = ['off', 'all', 'artist', 'album', 'song']; // repeat scope cycle
  const RESTART_INSTEAD_OF_PREVIOUS_SECONDS = 3;

  const audioElement = new Audio();
  audioElement.preload = 'auto';

  const eventHandlers = new Map();
  let audioContext = null;
  let fadeGain = null;               // master gain used for the fade out / fade in between songs
  let fadeSwitchTimerId = null;
  let fadePauseTimerId = null;     // pending hard pause once a pause fade-out has finished
  const FADE_OUT_SECONDS = 0.25;
  const FADE_IN_SECONDS = 0.4;

  function initializeAudioGraph() {
    if (audioContext) return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    audioContext = new AudioContextClass();
    const source = audioContext.createMediaElementSource(audioElement);
    fadeGain = audioContext.createGain();
    source.connect(fadeGain);
    fadeGain.connect(audioContext.destination);
  }

  /** Ramps the master gain to `target` over `seconds`, starting from wherever it is now. */
  function fadeTo(target, seconds) {
    if (!fadeGain) return;
    const now = audioContext.currentTime;
    const param = fadeGain.gain;
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    param.linearRampToValueAtTime(target, now + seconds);
  }

  function setFadeLevel(level) {
    if (!fadeGain) return;
    fadeGain.gain.cancelScheduledValues(audioContext.currentTime);
    fadeGain.gain.setValueAtTime(level, audioContext.currentTime);
  }

  const playback = {
    queue: [],             // songs of the album that was double-clicked
    playOrder: [],         // queue indexes in playing order (shuffled when shuffle is on)
    playOrderPosition: -1, // current position inside playOrder
    objectUrl: null,       // blob URL of the song being played
    isShuffleOn: false,
    repeatMode: 'off',
    librarySongs: []
  };

  // ---------- Events ----------

  function on(eventName, handler) {
    if (!eventHandlers.has(eventName)) {
      eventHandlers.set(eventName, []);
    }
    eventHandlers.get(eventName).push(handler);
  }

  function emit(eventName, payload) {
    (eventHandlers.get(eventName) || []).forEach(function (handler) { handler(payload); });
  }

  function emitTimeUpdate() {
    emit('timeupdate', {
      currentTime: audioElement.currentTime,
      duration: Number.isFinite(audioElement.duration) ? audioElement.duration : 0
    });
  }

  // ---------- Queue helpers ----------

  function getCurrentSong() {
    const queueIndex = playback.playOrder[playback.playOrderPosition];
    return playback.queue[queueIndex] || null;
  }

  function shuffleInPlace(items) {
    for (let index = items.length - 1; index > 0; index--) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      const temporary = items[index];
      items[index] = items[swapIndex];
      items[swapIndex] = temporary;
    }
  }

  /** Builds playOrder so that startQueueIndex plays first (shuffle) or at its natural place. */
  function buildPlayOrder(startQueueIndex) {
    const queueIndexes = playback.queue.map(function (_, index) { return index; });

    if (!playback.isShuffleOn) {
      playback.playOrder = queueIndexes;
      playback.playOrderPosition = startQueueIndex;
      return;
    }
    const otherIndexes = queueIndexes.filter(function (index) { return index !== startQueueIndex; });
    shuffleInPlace(otherIndexes);
    playback.playOrder = [startQueueIndex].concat(otherIndexes);
    playback.playOrderPosition = 0;
  }

  function hasNextSong() {
    return playback.playOrderPosition < playback.playOrder.length - 1;
  }

  function restartQueueFromBeginning() {
    const startIndex = playback.isShuffleOn ? Math.floor(Math.random() * playback.queue.length) : 0;
    buildPlayOrder(startIndex);
    loadCurrentSongAndPlay();
  }

  // ---------- Loading and playing ----------

  function releaseCurrentObjectUrl() {
    if (playback.objectUrl) {
      URL.revokeObjectURL(playback.objectUrl);
      playback.objectUrl = null;
    }
  }

  function loadCurrentSongAndPlay() {
    const song = getCurrentSong();
    if (!song) {
      return;
    }
    clearTimeout(fadeSwitchTimerId);
    clearTimeout(fadePauseTimerId);
    fadePauseTimerId = null;
    emit('songchange', song); // the interface switches straight away

    const isAudiblyPlaying = audioContext && audioContext.state === 'running' && fadeGain
      && !audioElement.paused && !audioElement.ended;
    if (isAudiblyPlaying) {
      // Fade the current song out, then swap in the new one (which fades in).
      fadeTo(0, FADE_OUT_SECONDS);
      fadeSwitchTimerId = setTimeout(startCurrentSong, FADE_OUT_SECONDS * 1000);
    } else {
      startCurrentSong();
    }
  }

  function startCurrentSong() {
    const song = getCurrentSong();
    if (!song) {
      return;
    }
    releaseCurrentObjectUrl();
    // Re-slicing gives the blob an explicit audio MIME type (browsers leave it empty for .flac).
    playback.objectUrl = URL.createObjectURL(song.file.slice(0, song.file.size, song.mimeType));
    audioElement.src = playback.objectUrl;
    emitTimeUpdate();

    initializeAudioGraph();
    setFadeLevel(0);
    // Fade in once audio is really coming out (loading a big file can take a moment).
    audioElement.addEventListener('playing', function fadeInWhenPlaying() {
      fadeTo(1, FADE_IN_SECONDS);
    }, { once: true });
    startElementPlayback();
  }

  /** Starts the <audio> element without touching the fade level (callers manage the fade). */
  function startElementPlayback() {
    initializeAudioGraph();
    if (!getCurrentSong()) {
      return;
    }
    if (audioContext && audioContext.state === 'suspended') audioContext.resume();
    const playPromise = audioElement.play();
    if (playPromise) {
      playPromise.catch(handlePlayRejected);
    }
  }

  /** Resumes playback with a fade in (also cancels a pause that is still fading out). */
  function play() {
    initializeAudioGraph();
    if (!getCurrentSong()) {
      return;
    }
    clearTimeout(fadePauseTimerId);
    fadePauseTimerId = null;

    if (!fadeGain) {
      startElementPlayback();
      return;
    }
    if (audioElement.paused) {
      setFadeLevel(0); // start silent, then ramp up
      startElementPlayback();
    } else {
      emit('playstatechange', true); // a pause was fading out: the UI had already switched to "paused"
    }
    fadeTo(1, FADE_IN_SECONDS);
  }

  function handlePlayRejected(error) {
    if (error && error.name === 'AbortError') {
      return; // the song was switched before it started; not a real failure
    }
    emit('playbackerror', getCurrentSong());
  }

  // ---------- Public controls ----------

  function playQueue(songs, startIndex) {
    playback.queue = songs.slice();
    buildPlayOrder(startIndex);
    if (playback.repeatMode !== 'off') rebuildQueueForMode();
    loadCurrentSongAndPlay();
  }

  /**
   * Puts a song in the player without playing it, and jumps to startTime once the file's
   * metadata is known. Used to restore the previous session. onReady runs once the position
   * has been applied (or loading failed).
   */
  function restoreQueue(songs, startIndex, startTime, onReady) {
    playback.queue = songs.slice();
    buildPlayOrder(startIndex);
    if (playback.repeatMode !== 'off') rebuildQueueForMode();
    const song = getCurrentSong();
    if (!song) {
      if (onReady) onReady();
      return;
    }
    clearTimeout(fadeSwitchTimerId);
    clearTimeout(fadePauseTimerId);
    fadePauseTimerId = null;
    emit('songchange', song);

    releaseCurrentObjectUrl();
    playback.objectUrl = URL.createObjectURL(song.file.slice(0, song.file.size, song.mimeType));
    audioElement.src = playback.objectUrl;
    emitTimeUpdate();

    function finish() {
      audioElement.removeEventListener('loadedmetadata', applyStartTime);
      audioElement.removeEventListener('error', finish);
      if (onReady) onReady();
    }
    function applyStartTime() {
      const duration = audioElement.duration;
      if (startTime > 0 && Number.isFinite(duration) && startTime < duration) {
        audioElement.currentTime = startTime;
      }
      emitTimeUpdate();
      finish();
    }
    audioElement.addEventListener('loadedmetadata', applyStartTime);
    audioElement.addEventListener('error', finish);
  }

  /** Restores shuffle and repeat at start-up, before any song is queued. */
  function setModes(isShuffleOn, repeatMode) {
    playback.isShuffleOn = Boolean(isShuffleOn);
    playback.repeatMode = REPEAT_MODES.includes(repeatMode) ? repeatMode : 'off';
    emit('modechange', getModeState());
  }

  function setLibrarySongs(songs) {
    playback.librarySongs = songs.slice();
  }

  function getScopedSongs(song, mode) {
    if (!song) return playback.queue;
    if (mode === 'all') return playback.librarySongs;
    if (mode === 'artist') return playback.librarySongs.filter(function (item) { return item.album.artist === song.album.artist; });
    if (mode === 'album') return song.album.songs.slice();
    if (mode === 'song') return [song];
    return song.album.songs.slice();
  }

  function rebuildQueueForMode() {
    const currentSong = getCurrentSong();
    if (!currentSong) return;
    const scopedSongs = getScopedSongs(currentSong, playback.repeatMode);
    const currentIndex = Math.max(0, scopedSongs.findIndex(function (song) { return song.id === currentSong.id; }));
    playback.queue = scopedSongs;
    buildPlayOrder(currentIndex);
  }

  function isPauseFading() {
    return fadePauseTimerId !== null;
  }

  /** Fades the volume out, then pauses. The UI switches to "paused" straight away. */
  function pause() {
    const isAudiblyPlaying = audioContext && audioContext.state === 'running' && fadeGain
      && !audioElement.paused && !audioElement.ended;
    if (!isAudiblyPlaying) {
      audioElement.pause();
      return;
    }
    if (isPauseFading()) {
      return;
    }
    emit('playstatechange', false);
    fadeTo(0, FADE_OUT_SECONDS);
    fadePauseTimerId = setTimeout(function () {
      fadePauseTimerId = null;
      audioElement.pause();
    }, FADE_OUT_SECONDS * 1000);
  }

  function togglePlayPause() {
    if (audioElement.paused || isPauseFading()) {
      play();
    } else {
      pause();
    }
  }

  function playNext() {
    if (playback.queue.length === 0) {
      return;
    }
    if (hasNextSong()) {
      playback.playOrderPosition += 1;
      loadCurrentSongAndPlay();
    } else {
      restartQueueFromBeginning(); // wraps around, like most players
    }
  }

  function playPrevious() {
    if (playback.queue.length === 0) {
      return;
    }
    const isFarIntoSong = audioElement.currentTime > RESTART_INSTEAD_OF_PREVIOUS_SECONDS;
    if (isFarIntoSong || playback.playOrderPosition === 0) {
      audioElement.currentTime = 0;
      return;
    }
    playback.playOrderPosition -= 1;
    loadCurrentSongAndPlay();
  }

  function seekToSeconds(seconds) {
    if (Number.isFinite(audioElement.duration)) {
      audioElement.currentTime = Math.min(Math.max(seconds, 0), audioElement.duration);
    }
  }

  function seekToFraction(fraction) {
    if (Number.isFinite(audioElement.duration)) {
      seekToSeconds(fraction * audioElement.duration);
    }
  }

  function seekBySeconds(deltaSeconds) {
    seekToSeconds(audioElement.currentTime + deltaSeconds);
  }

  /** Stops playback, forgets the queue and tells the UI there is no current song. */
  function stop() {
    clearTimeout(fadeSwitchTimerId);
    clearTimeout(fadePauseTimerId);
    fadePauseTimerId = null;
    setFadeLevel(1);
    audioElement.pause();
    releaseCurrentObjectUrl();
    audioElement.removeAttribute('src');
    audioElement.load();
    playback.queue = [];
    playback.playOrder = [];
    playback.playOrderPosition = -1;
    emit('songchange', null);
    emit('playstatechange', false);
    emitTimeUpdate();
  }

  function toggleShuffle() {
    playback.isShuffleOn = !playback.isShuffleOn;
    if (playback.queue.length > 0) {
      buildPlayOrder(playback.playOrder[playback.playOrderPosition]); // keep the current song
    }
    emit('modechange', getModeState());
  }

  /** off -> all -> artist -> album -> song -> off */
  function cycleRepeatMode() {
    const nextIndex = (REPEAT_MODES.indexOf(playback.repeatMode) + 1) % REPEAT_MODES.length;
    playback.repeatMode = REPEAT_MODES[nextIndex];
    rebuildQueueForMode();
    emit('modechange', getModeState());
  }

  function setVolume(volume) {
    audioElement.volume = Math.min(Math.max(volume, 0), 1);
    audioElement.muted = audioElement.volume === 0;
  }

  /** Restores volume and mute state exactly (setVolume would unmute at 0 and clamp differently). */
  function restoreVolume(volume, isMuted) {
    audioElement.volume = Math.min(Math.max(volume, 0), 1);
    audioElement.muted = Boolean(isMuted);
  }

  function toggleMute() {
    audioElement.muted = !audioElement.muted;
  }

  function getModeState() {
    return { isShuffleOn: playback.isShuffleOn, repeatMode: playback.repeatMode };
  }

  function getVolumeState() {
    return { volume: audioElement.volume, isMuted: audioElement.muted };
  }

  // ---------- <audio> element events ----------

  function handleSongEnded() {
    if (playback.repeatMode === 'song') {
      audioElement.currentTime = 0;
      startElementPlayback();
    } else if (hasNextSong()) {
      playback.playOrderPosition += 1;
      loadCurrentSongAndPlay();
    } else if (playback.repeatMode !== 'off') {
      restartQueueFromBeginning();
    } else {
      audioElement.currentTime = 0; // end of the queue: rewind and wait
      emitTimeUpdate();
    }
  }

  audioElement.addEventListener('play', function () { emit('playstatechange', true); });
  audioElement.addEventListener('pause', function () { emit('playstatechange', false); });
  audioElement.addEventListener('ended', handleSongEnded);
  audioElement.addEventListener('timeupdate', emitTimeUpdate);
  audioElement.addEventListener('durationchange', emitTimeUpdate);
  audioElement.addEventListener('volumechange', function () { emit('volumechange', getVolumeState()); });
  audioElement.addEventListener('error', function () {
    if (audioElement.getAttribute('src')) {
      emit('playbackerror', getCurrentSong());
    }
  });

  app.audioPlayer = {
    on,
    playQueue,
    restoreQueue,
    setModes,
    restoreVolume,
    setLibrarySongs,
    play,
    pause,
    togglePlayPause,
    playNext,
    playPrevious,
    seekToSeconds,
    seekToFraction,
    seekBySeconds,
    stop,
    toggleShuffle,
    cycleRepeatMode,
    setVolume,
    toggleMute,
    getModeState,
    getCurrentSong,
    getVolumeState
  };
})(window.MusicPlayer = window.MusicPlayer || {});
