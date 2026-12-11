/*
 * Playback engine: queue, shuffle, repeat and the <audio> element. Contains no UI code.
 *
 * Events (subscribe with audioPlayer.on):
 *   songchange(song | null)   playstatechange(isPlaying)   timeupdate({ currentTime, duration })
 *   modechange({ isShuffleOn, repeatMode })   volumechange({ volume, isMuted })   playbackerror(song)
 *   normalizationchange({ isEnabled })
 *
 * Loudness normalization: every song is measured once (ITU-R BS.1770 style integrated loudness,
 * in LUFS), the result is cached in LocalStorage, and a per-song gain moves it to TARGET_LUFS.
 * The audio graph is: <audio> -> normalizeGain -> limiter -> fadeGain -> speakers.
 */
(function (app) {
	"use strict";

	const REPEAT_MODES = ["off", "all", "artist", "album", "song"]; // repeat scope cycle
	const RESTART_INSTEAD_OF_PREVIOUS_SECONDS = 3;

	// ---------- Loudness normalization settings ----------
	const TARGET_LUFS = -14; // same target as most streaming services
	const MAX_BOOST_DB = 12; // never boost a quiet song by more than this
	const MAX_CUT_DB = 24; // never attenuate a loud song by more than this
	const SILENT_LUFS = -70; // reported for (almost) silent songs
	const ANALYSIS_SAMPLE_RATE = 22050; // songs are decoded at this rate to save memory
	const MAX_MEASURE_FILE_BYTES = 120 * 1024 * 1024; // longer files are played without normalization
	const PREFETCH_DELAY_MILLISECONDS = 2000; // measure the next song shortly after a song starts
	const LOUDNESS_STORAGE_KEY = "folderMusicPlayer.loudness.v1";

	const audioElement = new Audio();
	audioElement.preload = "auto";

	const eventHandlers = new Map();
	let audioContext = null;
	let normalizeGain = null; // per-song loudness correction
	let limiter = null; // catches peaks created by boosting quiet songs
	let fadeGain = null; // master gain used for the fade out / fade in between songs
	let fadeSwitchTimerId = null;
	let fadePauseTimerId = null; // pending hard pause once a pause fade-out has finished
	const FADE_OUT_SECONDS = 0.25;
	const FADE_IN_SECONDS = 0.4;

	let currentNormalizationGain = 1; // linear gain for the current song
	let songStartToken = 0; // bumped whenever a different song is requested; cancels stale async work
	let suppressNextPauseEvent = false; // set when we pause the element silently while a measurement runs

	function initializeAudioGraph() {
		if (audioContext) return;
		const AudioContextClass = window.AudioContext || window.webkitAudioContext;
		if (!AudioContextClass) return;
		audioContext = new AudioContextClass();
		const source = audioContext.createMediaElementSource(audioElement);

		normalizeGain = audioContext.createGain();
		normalizeGain.gain.value = currentNormalizationGain;

		limiter = audioContext.createDynamicsCompressor();
		limiter.threshold.value = -1;
		limiter.knee.value = 0;
		limiter.ratio.value = 20;
		limiter.attack.value = 0.002;
		limiter.release.value = 0.1;

		fadeGain = audioContext.createGain();
		source.connect(normalizeGain);
		normalizeGain.connect(limiter);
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

	// ---------- Loudness normalization ----------

	const loudnessStore = readLoudnessStore(); // { isEnabled, entries: { songKey: lufs } }
	const failedMeasurementKeys = new Set(); // songs that could not be measured this session
	const pendingMeasurements = new Map(); // songKey -> Promise<gain>
	let measurementChain = Promise.resolve(); // measurements run one at a time (decoding is heavy)

	function readLoudnessStore() {
		const defaults = { isEnabled: true, entries: {} };
		try {
			const parsed = JSON.parse(localStorage.getItem(LOUDNESS_STORAGE_KEY) || "null");
			if (!parsed || typeof parsed !== "object") return defaults;
			return {
				isEnabled: parsed.isEnabled !== false,
				entries: parsed.entries && typeof parsed.entries === "object" ? parsed.entries : {},
			};
		} catch (error) {
			return defaults;
		}
	}

	function writeLoudnessStore() {
		try {
			localStorage.setItem(LOUDNESS_STORAGE_KEY, JSON.stringify(loudnessStore));
		} catch (error) {
			// storage unavailable or full: songs are simply measured again next session
		}
	}

	/** Path + size + modified time identifies a file across sessions (song ids are not stable). */
	function getLoudnessKey(song) {
		const file = song.file;
		return song.path + "|" + (file ? file.size : 0) + "|" + (file ? file.lastModified : 0);
	}

	function gainFromLoudness(lufs) {
		if (typeof lufs !== "number" || !Number.isFinite(lufs)) return 1;
		const gainDb = Math.min(Math.max(TARGET_LUFS - lufs, -MAX_CUT_DB), MAX_BOOST_DB);
		return Math.pow(10, gainDb / 20);
	}

	/** The gain for a song if it is already known (cached, disabled or unmeasurable), otherwise null. */
	function getKnownNormalizationGain(song) {
		if (!loudnessStore.isEnabled) return 1;
		const key = getLoudnessKey(song);
		const cached = loudnessStore.entries[key];
		if (typeof cached === "number") return gainFromLoudness(cached);
		if (failedMeasurementKeys.has(key)) return 1;
		return null;
	}

	/** Applies a gain to the normalization node (or remembers it until the audio graph exists). */
	function applyNormalizationGain(gain, isSmooth) {
		currentNormalizationGain = gain;
		if (!normalizeGain) return;
		const now = audioContext.currentTime;
		const param = normalizeGain.gain;
		param.cancelScheduledValues(now);
		if (isSmooth) {
			param.setTargetAtTime(gain, now, 0.05);
		} else {
			param.setValueAtTime(gain, now);
		}
	}

	/** Resolves with the linear gain for a song, measuring it first if needed. Never rejects. */
	function measureNormalizationGain(song) {
		const knownGain = getKnownNormalizationGain(song);
		if (knownGain !== null) return Promise.resolve(knownGain);

		const key = getLoudnessKey(song);
		if (pendingMeasurements.has(key)) return pendingMeasurements.get(key);

		const measurement = measurementChain
			.then(function () {
				return measureSongLoudness(song.file);
			})
			.then(function (lufs) {
				if (lufs === null) {
					failedMeasurementKeys.add(key);
				} else {
					loudnessStore.entries[key] = lufs;
					writeLoudnessStore();
				}
				return gainFromLoudness(lufs);
			})
			.catch(function () {
				failedMeasurementKeys.add(key);
				return 1;
			})
			.then(function (gain) {
				pendingMeasurements.delete(key);
				return gain;
			});

		pendingMeasurements.set(key, measurement);
		measurementChain = measurement;
		return measurement;
	}

	/** Decodes the file and returns its integrated loudness in LUFS, or null if it cannot be measured. */
	async function measureSongLoudness(file) {
		if (!file || file.size > MAX_MEASURE_FILE_BYTES) return null;
		const OfflineContextClass = window.OfflineAudioContext || window.webkitOfflineAudioContext;
		if (!OfflineContextClass) return null;
		try {
			const encoded = await file.arrayBuffer();
			const decoded = await new OfflineContextClass(1, 1, ANALYSIS_SAMPLE_RATE).decodeAudioData(encoded);
			const weighted = await applyKWeighting(decoded, OfflineContextClass);
			return computeGatedLoudness(weighted);
		} catch (error) {
			return null;
		}
	}

	/** K-weighting (BS.1770): a high shelf of +4 dB around 1.5 kHz followed by a 38 Hz high-pass. */
	function applyKWeighting(decoded, OfflineContextClass) {
		const context = new OfflineContextClass(decoded.numberOfChannels, decoded.length, decoded.sampleRate);
		const source = context.createBufferSource();
		source.buffer = decoded;

		const shelf = context.createBiquadFilter();
		shelf.type = "highshelf";
		shelf.frequency.value = 1500;
		shelf.gain.value = 4;

		const highPass = context.createBiquadFilter();
		highPass.type = "highpass";
		highPass.frequency.value = 38;
		highPass.Q.value = -6.02; // Web Audio expresses high-pass Q in dB: -6.02 dB = Q of 0.5

		source.connect(shelf);
		shelf.connect(highPass);
		highPass.connect(context.destination);
		source.start();
		return context.startRendering();
	}

	/** Integrated loudness: 400 ms blocks every 100 ms, absolute gate -70 LUFS, relative gate -10 LU. */
	function computeGatedLoudness(buffer) {
		const stepSamples = Math.round(buffer.sampleRate * 0.1);
		const stepsPerBlock = 4;
		const chunkCount = Math.floor(buffer.length / stepSamples);
		if (chunkCount === 0) return SILENT_LUFS;

		// Sum of squares per 100 ms chunk, added up over all channels.
		const chunkEnergy = new Float64Array(chunkCount);
		for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
			const samples = buffer.getChannelData(channel);
			for (let chunk = 0; chunk < chunkCount; chunk++) {
				let sum = 0;
				const end = (chunk + 1) * stepSamples;
				for (let index = chunk * stepSamples; index < end; index++) {
					sum += samples[index] * samples[index];
				}
				chunkEnergy[chunk] += sum;
			}
		}

		const blockMeanSquares = [];
		if (chunkCount < stepsPerBlock) {
			let total = 0;
			for (let chunk = 0; chunk < chunkCount; chunk++) total += chunkEnergy[chunk];
			blockMeanSquares.push(total / (chunkCount * stepSamples));
		} else {
			const blockSamples = stepSamples * stepsPerBlock;
			for (let chunk = 0; chunk + stepsPerBlock <= chunkCount; chunk++) {
				let total = 0;
				for (let offset = 0; offset < stepsPerBlock; offset++) total += chunkEnergy[chunk + offset];
				blockMeanSquares.push(total / blockSamples);
			}
		}

		const toLufs = function (meanSquare) {
			return -0.691 + 10 * Math.log10(meanSquare);
		};
		const mean = function (values) {
			let sum = 0;
			for (let index = 0; index < values.length; index++) sum += values[index];
			return values.length ? sum / values.length : 0;
		};

		const absoluteGated = blockMeanSquares.filter(function (meanSquare) {
			return meanSquare > 0 && toLufs(meanSquare) > -70;
		});
		if (absoluteGated.length === 0) return SILENT_LUFS;

		const relativeThreshold = toLufs(mean(absoluteGated)) - 10;
		const relativeGated = absoluteGated.filter(function (meanSquare) {
			return toLufs(meanSquare) > relativeThreshold;
		});
		const finalLoudness = toLufs(mean(relativeGated.length ? relativeGated : absoluteGated));
		return Number.isFinite(finalLoudness) ? finalLoudness : SILENT_LUFS;
	}

	/** Measures the song that will play next so its start is instant. */
	function prefetchNextSongLoudness() {
		if (!loudnessStore.isEnabled) return;
		const nextQueueIndex = playback.playOrder[playback.playOrderPosition + 1];
		const nextSong = playback.queue[nextQueueIndex];
		if (!nextSong) return;
		setTimeout(function () {
			if (loudnessStore.isEnabled) measureNormalizationGain(nextSong);
		}, PREFETCH_DELAY_MILLISECONDS);
	}

	function setNormalizationEnabled(isEnabled) {
		isEnabled = Boolean(isEnabled);
		if (isEnabled === loudnessStore.isEnabled) return;
		loudnessStore.isEnabled = isEnabled;
		writeLoudnessStore();

		const song = getCurrentSong();
		if (!isEnabled) {
			applyNormalizationGain(1, true);
		} else if (song) {
			const token = songStartToken;
			measureNormalizationGain(song).then(function (gain) {
				if (token === songStartToken && loudnessStore.isEnabled) applyNormalizationGain(gain, true);
			});
		}
		emit("normalizationchange", { isEnabled: isEnabled });
	}

	function isNormalizationEnabled() {
		return loudnessStore.isEnabled;
	}

	const playback = {
		queue: [], // songs of the album that was double-clicked
		playOrder: [], // queue indexes in playing order (shuffled when shuffle is on)
		playOrderPosition: -1, // current position inside playOrder
		objectUrl: null, // blob URL of the song being played
		isShuffleOn: false,
		repeatMode: "off",
		librarySongs: [],
	};

	// ---------- Events ----------

	function on(eventName, handler) {
		if (!eventHandlers.has(eventName)) {
			eventHandlers.set(eventName, []);
		}
		eventHandlers.get(eventName).push(handler);
	}

	function emit(eventName, payload) {
		(eventHandlers.get(eventName) || []).forEach(function (handler) {
			handler(payload);
		});
	}

	function emitTimeUpdate() {
		emit("timeupdate", {
			currentTime: audioElement.currentTime,
			duration: Number.isFinite(audioElement.duration) ? audioElement.duration : 0,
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
		const queueIndexes = playback.queue.map(function (_, index) {
			return index;
		});

		if (!playback.isShuffleOn) {
			playback.playOrder = queueIndexes;
			playback.playOrderPosition = startQueueIndex;
			return;
		}
		const otherIndexes = queueIndexes.filter(function (index) {
			return index !== startQueueIndex;
		});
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
		const token = ++songStartToken;
		emit("songchange", song); // the interface switches straight away

		const isAudiblyPlaying =
			audioContext && audioContext.state === "running" && fadeGain && !audioElement.paused && !audioElement.ended;
		if (isAudiblyPlaying) {
			// Fade the current song out, then swap in the new one (which fades in).
			fadeTo(0, FADE_OUT_SECONDS);
			fadeSwitchTimerId = setTimeout(function () {
				startOnceGainIsKnown(token);
			}, FADE_OUT_SECONDS * 1000);
		} else {
			startOnceGainIsKnown(token);
		}
	}

	/**
	 * Starts the current song as soon as its normalization gain is known. Cached songs start
	 * immediately; a song that has never been measured is analysed first (usually about a second).
	 */
	function startOnceGainIsKnown(token) {
		if (token !== songStartToken) return;
		const song = getCurrentSong();
		if (!song) {
			return;
		}
		const knownGain = getKnownNormalizationGain(song);
		if (knownGain !== null) {
			applyNormalizationGain(knownGain, false);
			startCurrentSong();
			return;
		}

		// Silence the old song and wait for the measurement. The UI keeps showing "playing".
		if (!audioElement.paused) {
			suppressNextPauseEvent = true;
			audioElement.pause();
		}
		emit("timeupdate", { currentTime: 0, duration: 0 });
		measureNormalizationGain(song).then(function (gain) {
			if (token !== songStartToken) return; // another song was requested meanwhile
			applyNormalizationGain(gain, false);
			startCurrentSong();
		});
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
		audioElement.addEventListener(
			"playing",
			function fadeInWhenPlaying() {
				fadeTo(1, FADE_IN_SECONDS);
			},
			{ once: true },
		);
		startElementPlayback();
		prefetchNextSongLoudness();
	}

	/** Starts the <audio> element without touching the fade level (callers manage the fade). */
	function startElementPlayback() {
		initializeAudioGraph();
		if (!getCurrentSong()) {
			return;
		}
		if (audioContext && audioContext.state === "suspended") audioContext.resume();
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
			emit("playstatechange", true); // a pause was fading out: the UI had already switched to "paused"
		}
		fadeTo(1, FADE_IN_SECONDS);
	}

	function handlePlayRejected(error) {
		if (error && error.name === "AbortError") {
			return; // the song was switched before it started; not a real failure
		}
		emit("playbackerror", getCurrentSong());
	}

	// ---------- Public controls ----------

	function playQueue(songs, startIndex) {
		playback.queue = songs.slice();
		buildPlayOrder(startIndex);
		if (playback.repeatMode !== "off") rebuildQueueForMode();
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
		if (playback.repeatMode !== "off") rebuildQueueForMode();
		const song = getCurrentSong();
		if (!song) {
			if (onReady) onReady();
			return;
		}
		clearTimeout(fadeSwitchTimerId);
		clearTimeout(fadePauseTimerId);
		fadePauseTimerId = null;
		const token = ++songStartToken;
		emit("songchange", song);

		// Prepare the normalization gain so the restored song is at the right level once it is played.
		measureNormalizationGain(song).then(function (gain) {
			if (token === songStartToken) applyNormalizationGain(gain, false);
		});

		releaseCurrentObjectUrl();
		playback.objectUrl = URL.createObjectURL(song.file.slice(0, song.file.size, song.mimeType));
		audioElement.src = playback.objectUrl;
		emitTimeUpdate();

		function finish() {
			audioElement.removeEventListener("loadedmetadata", applyStartTime);
			audioElement.removeEventListener("error", finish);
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
		audioElement.addEventListener("loadedmetadata", applyStartTime);
		audioElement.addEventListener("error", finish);
	}

	/** Restores shuffle and repeat at start-up, before any song is queued. */
	function setModes(isShuffleOn, repeatMode) {
		playback.isShuffleOn = Boolean(isShuffleOn);
		playback.repeatMode = REPEAT_MODES.includes(repeatMode) ? repeatMode : "off";
		emit("modechange", getModeState());
	}

	function setLibrarySongs(songs) {
		playback.librarySongs = songs.slice();
	}

	function getScopedSongs(song, mode) {
		if (!song) return playback.queue;
		if (mode === "all") return playback.librarySongs;
		if (mode === "artist")
			return playback.librarySongs.filter(function (item) {
				return item.album.artist === song.album.artist;
			});
		if (mode === "album") return song.album.songs.slice();
		if (mode === "song") return [song];
		return song.album.songs.slice();
	}

	function rebuildQueueForMode() {
		const currentSong = getCurrentSong();
		if (!currentSong) return;
		const scopedSongs = getScopedSongs(currentSong, playback.repeatMode);
		const currentIndex = Math.max(
			0,
			scopedSongs.findIndex(function (song) {
				return song.id === currentSong.id;
			}),
		);
		playback.queue = scopedSongs;
		buildPlayOrder(currentIndex);
	}

	function isPauseFading() {
		return fadePauseTimerId !== null;
	}

	/** Fades the volume out, then pauses. The UI switches to "paused" straight away. */
	function pause() {
		const isAudiblyPlaying =
			audioContext && audioContext.state === "running" && fadeGain && !audioElement.paused && !audioElement.ended;
		if (!isAudiblyPlaying) {
			audioElement.pause();
			return;
		}
		if (isPauseFading()) {
			return;
		}
		emit("playstatechange", false);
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
		songStartToken += 1; // cancels a song that was still waiting for its loudness measurement
		setFadeLevel(1);
		audioElement.pause();
		releaseCurrentObjectUrl();
		audioElement.removeAttribute("src");
		audioElement.load();
		playback.queue = [];
		playback.playOrder = [];
		playback.playOrderPosition = -1;
		emit("songchange", null);
		emit("playstatechange", false);
		emitTimeUpdate();
	}

	function toggleShuffle() {
		playback.isShuffleOn = !playback.isShuffleOn;
		if (playback.queue.length > 0) {
			buildPlayOrder(playback.playOrder[playback.playOrderPosition]); // keep the current song
		}
		emit("modechange", getModeState());
	}

	/** off -> all -> artist -> album -> song -> off */
	function cycleRepeatMode() {
		const nextIndex = (REPEAT_MODES.indexOf(playback.repeatMode) + 1) % REPEAT_MODES.length;
		playback.repeatMode = REPEAT_MODES[nextIndex];
		rebuildQueueForMode();
		emit("modechange", getModeState());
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
		if (playback.repeatMode === "song") {
			audioElement.currentTime = 0;
			startElementPlayback();
		} else if (hasNextSong()) {
			playback.playOrderPosition += 1;
			loadCurrentSongAndPlay();
		} else if (playback.repeatMode !== "off") {
			restartQueueFromBeginning();
		} else {
			audioElement.currentTime = 0; // end of the queue: rewind and wait
			emitTimeUpdate();
		}
	}

	audioElement.addEventListener("play", function () {
		emit("playstatechange", true);
	});
	audioElement.addEventListener("pause", function () {
		if (suppressNextPauseEvent) {
			suppressNextPauseEvent = false; // a silent pause while the next song is being measured
			return;
		}
		emit("playstatechange", false);
	});
	audioElement.addEventListener("ended", handleSongEnded);
	audioElement.addEventListener("timeupdate", emitTimeUpdate);
	audioElement.addEventListener("durationchange", emitTimeUpdate);
	audioElement.addEventListener("volumechange", function () {
		emit("volumechange", getVolumeState());
	});
	audioElement.addEventListener("error", function () {
		if (audioElement.getAttribute("src")) {
			emit("playbackerror", getCurrentSong());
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
		setNormalizationEnabled,
		isNormalizationEnabled,
		getModeState,
		getCurrentSong,
		getVolumeState,
	};
})((window.MusicPlayer = window.MusicPlayer || {}));
