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
  const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  // Octave-spaced bands: Q = sqrt(2) gives each peaking band a one-octave width so that
  // neighbouring bands overlap only slightly (Q = 1 made them overlap so much that the
  // real boost ended up far higher than the slider value).
  const EQ_PEAKING_Q = Math.SQRT2;
  const EQ_LIMITER_THRESHOLD = 0.85;  // below this level the limiter is completely transparent
  const EQ_LIMITER_HEADROOM = 4;      // the limiter can absorb peaks up to 4x full scale (+12 dB)
  let audioContext = null;
  let equalizerFilters = [];
  let fadeGain = null;               // master gain used for the fade out / fade in between songs
  let fadeSwitchTimerId = null;
  const FADE_OUT_SECONDS = 0.25;
  const FADE_IN_SECONDS = 0.4;
  const equalizerGains = EQ_FREQUENCIES.map(function () { return 0; });

  // Soft limiter: linear up to the threshold, then a smooth tanh knee that never exceeds
  // +/-1. Boosting a band therefore makes the music louder (as expected) and only the
  // rare peaks that would go over full scale are rounded off instead of hard-clipping.
  function createLimiterCurve() {
    const points = 4097;
    const curve = new Float32Array(points);
    const knee = 1 - EQ_LIMITER_THRESHOLD;
    for (let i = 0; i < points; i++) {
      const x = ((i / (points - 1)) * 2 - 1) * EQ_LIMITER_HEADROOM; // signal level
      const level = Math.abs(x);
      const out = level <= EQ_LIMITER_THRESHOLD
        ? level
        : EQ_LIMITER_THRESHOLD + knee * Math.tanh((level - EQ_LIMITER_THRESHOLD) / knee);
      curve[i] = x < 0 ? -out : out;
    }
    return curve;
  }

  function initializeAudioGraph() {
    if (audioContext) return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    audioContext = new AudioContextClass();
    const source = audioContext.createMediaElementSource(audioElement);
    equalizerFilters = EQ_FREQUENCIES.map(function (frequency, index) {
      const filter = audioContext.createBiquadFilter();
      // Outer bands are shelves (like other equalizers) so boosting 16 kHz lifts the whole
      // top end smoothly instead of adding a narrow, harsh bump just below Nyquist.
      filter.type = index === 0 ? 'lowshelf'
        : index === EQ_FREQUENCIES.length - 1 ? 'highshelf'
        : 'peaking';
      filter.frequency.value = frequency;
      filter.Q.value = EQ_PEAKING_Q;
      filter.gain.value = equalizerGains[index];
      return filter;
    });
    const limiterInput = audioContext.createGain();
    limiterInput.gain.value = 1 / EQ_LIMITER_HEADROOM; // WaveShaper only sees -1..1
    const limiter = audioContext.createWaveShaper();
    limiter.curve = createLimiterCurve();
    limiter.oversample = 'none'; // oversampling filters ring and overshoot full scale

    source.connect(equalizerFilters[0]);
    for (let index = 0; index < equalizerFilters.length - 1; index++) equalizerFilters[index].connect(equalizerFilters[index + 1]);
    equalizerFilters[equalizerFilters.length - 1].connect(limiterInput);
    limiterInput.connect(limiter);
    fadeGain = audioContext.createGain();
    limiter.connect(fadeGain);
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

  function setEqualizerBand(index, gain) {
    if (index < 0 || index >= EQ_FREQUENCIES.length) return;
    const clamped = Math.max(-20, Math.min(20, gain));
    equalizerGains[index] = clamped;
    initializeAudioGraph();
    if (equalizerFilters[index]) equalizerFilters[index].gain.value = clamped;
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
    play();
  }

  function play() {
    if (!getCurrentSong()) {
      return;
    }
    initializeAudioGraph();
    if (audioContext && audioContext.state === 'suspended') audioContext.resume();
    const playPromise = audioElement.play();
    if (playPromise) {
      playPromise.catch(handlePlayRejected);
    }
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

  function setLibrarySongs(songs) {
    playback.librarySongs = songs.slice();
  }

  function getScopedSongs(song, mode) {
    if (!song) return playback.queue;
    if (mode === 'all') return playback.librarySongs;
    if (mode === 'artist') return playback.librarySongs.filter(function (item) { return item.album.artistName === song.album.artistName; });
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

  function pause() {
    audioElement.pause();
  }

  function togglePlayPause() {
    if (audioElement.paused) {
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
      play();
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
    setLibrarySongs,
    setEqualizerBand,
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
