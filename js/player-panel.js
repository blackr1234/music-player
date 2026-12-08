/* Right section: the song being played, with big transport controls. */
(function (app) {
	"use strict";

	const { restartAnimation, setIcon } = app.dom;
	const { formatTime } = app.textUtils;
	const audioPlayer = app.audioPlayer;

	const SEEK_BAR_RESOLUTION = 1000; // must match max="" of #seek-bar

	const elements = {};
	let lastKnownDuration = 0;
	let isUserSeeking = false;

	function init() {
		collectElements();
		bindTransportButtons();
		bindSeekBar();
		bindVolumeControls();

		audioPlayer.on("playstatechange", renderPlayState);
		audioPlayer.on("timeupdate", renderTime);
		audioPlayer.on("modechange", renderModes);
		audioPlayer.on("volumechange", renderVolume);

		renderPlayState(false);
		renderTime({ currentTime: 0, duration: 0 });
		renderModes(audioPlayer.getModeState());
		renderVolume(audioPlayer.getVolumeState());
	}

	function collectElements() {
		[
			"player-cover-frame",
			"player-info",
			"player-title",
			"player-artist",
			"player-album",
			"player-artist-link",
			"player-album-link",
			"current-time",
			"duration",
			"seek-bar",
			"shuffle-button",
			"previous-button",
			"play-pause-button",
			"play-pause-icon",
			"next-button",
			"repeat-button",
			"mute-button",
			"mute-icon",
			"volume-bar",
		].forEach(function (id) {
			elements[id] = document.getElementById(id);
		});
	}

	// ---------- Buttons ----------

	function bindTransportButtons() {
		elements["shuffle-button"].addEventListener("click", audioPlayer.toggleShuffle);
		elements["previous-button"].addEventListener("click", audioPlayer.playPrevious);
		elements["play-pause-button"].addEventListener("click", audioPlayer.togglePlayPause);
		elements["next-button"].addEventListener("click", audioPlayer.playNext);
		elements["repeat-button"].addEventListener("click", audioPlayer.cycleRepeatMode);
		elements["player-artist-link"].addEventListener("click", function () {
			const song = currentSong;
			if (song) app.artistPanel.selectArtist(song.album.artist);
		});
		elements["player-album-link"].addEventListener("click", function () {
			const song = app.playerPanel.currentSong;
			if (song) {
				app.artistPanel.selectArtist(song.album.artist);
				app.albumPanel.scrollToAlbum(song.album);
			}
		});
	}

	function bindSeekBar() {
		const seekBar = elements["seek-bar"];
		// While dragging only the preview moves; the song jumps once the user lets go ("change").
		seekBar.addEventListener("input", function () {
			isUserSeeking = true;
			const fraction = seekBar.value / SEEK_BAR_RESOLUTION;
			setSeekBarPosition(fraction);
			elements["current-time"].textContent = formatTime(fraction * lastKnownDuration);
		});
		seekBar.addEventListener("change", function () {
			audioPlayer.seekToFraction(seekBar.value / SEEK_BAR_RESOLUTION);
			isUserSeeking = false;
		});
		seekBar.addEventListener(
			"wheel",
			function (event) {
				event.preventDefault();
				audioPlayer.seekBySeconds(event.deltaY < 0 ? 5 : -5);
			},
			{ passive: false },
		);
	}

	function bindVolumeControls() {
		elements["volume-bar"].addEventListener("input", function () {
			audioPlayer.setVolume(elements["volume-bar"].value / 100);
		});
		elements["volume-bar"].addEventListener(
			"wheel",
			function (event) {
				event.preventDefault();
				const nextVolume = Math.min(
					100,
					Math.max(0, Number(elements["volume-bar"].value) + (event.deltaY < 0 ? 5 : -5)),
				);
				audioPlayer.setVolume(nextVolume / 100);
			},
			{ passive: false },
		);
		elements["mute-button"].addEventListener("click", audioPlayer.toggleMute);
	}

	// ---------- Showing the current song ----------

	/** Fills in the song details and replays the cover / text entrance animations. */
	let currentSong = null;
	let coverRequestId = 0;

	/** Loads and decodes the new cover first, then fades it in over the old one (no blank flash). */
	async function crossfadeCover(song) {
		const requestId = ++coverRequestId;
		const coverFrame = elements["player-cover-frame"];
		const incoming = app.coverArt.createCoverElement(song.album, "cover--incoming");
		const image = incoming.querySelector("img");
		if (image) {
			image.loading = "eager"; // lazy images may never load while the panel is still hidden
			const timeout = new Promise((resolve) => setTimeout(resolve, 1500));
			await Promise.race([image.decode().catch(() => {}), timeout]);
			if (requestId !== coverRequestId) {
				return;
			}
		}
		const outgoing = Array.from(coverFrame.children);
		coverFrame.appendChild(incoming);
		void incoming.offsetWidth; // make the starting (transparent) state count before fading in
		incoming.classList.add("is-visible");
		outgoing.forEach((old) => old.classList.add("is-leaving"));
		setTimeout(() => {
			outgoing.forEach((old) => old.remove());
		}, 700);
	}

	function showSong(song) {
		currentSong = song;
		app.playerPanel.currentSong = song;
		elements["player-title"].textContent = song.title;
		elements["player-artist"].textContent = song.album.artistName;
		elements["player-album"].textContent = song.album.name;

		crossfadeCover(song);
		restartAnimation(elements["player-info"], "is-entering");
	}

	// ---------- Rendering state ----------

	function renderPlayState(isPlaying) {
		setIcon(elements["play-pause-icon"], isPlaying ? "pause" : "play");
		elements["play-pause-button"].setAttribute("aria-label", isPlaying ? "Pause" : "Play");
	}

	function setSeekBarPosition(fraction) {
		elements["seek-bar"].value = Math.round(fraction * SEEK_BAR_RESOLUTION);
		elements["seek-bar"].style.setProperty("--progress", fraction * 100 + "%");
	}

	function renderTime(timeState) {
		lastKnownDuration = timeState.duration;
		elements["duration"].textContent = formatTime(timeState.duration);
		elements["seek-bar"].disabled = timeState.duration === 0;
		if (isUserSeeking) {
			return;
		}
		elements["current-time"].textContent = formatTime(timeState.currentTime);
		setSeekBarPosition(timeState.duration > 0 ? timeState.currentTime / timeState.duration : 0);
	}

	function renderModes(modeState) {
		const shuffleButton = elements["shuffle-button"];
		shuffleButton.classList.toggle("is-active", modeState.isShuffleOn);
		shuffleButton.setAttribute("aria-pressed", String(modeState.isShuffleOn));
		shuffleButton.setAttribute("aria-label", modeState.isShuffleOn ? "Shuffle: on" : "Shuffle: off");

		const repeatButton = elements["repeat-button"];
		repeatButton.dataset.repeatMode = modeState.repeatMode;
		repeatButton.classList.toggle("is-active", modeState.repeatMode !== "off");
		const repeatIcon = {
			off: "repeatOff",
			all: "repeatAll",
			artist: "repeatArtist",
			album: "repeatAlbum",
			song: "repeatSong",
		}[modeState.repeatMode] || "repeat";
		setIcon(repeatButton.querySelector(".icon-button__icon"), repeatIcon);
		repeatButton.setAttribute("aria-label", "Repeat: " + describeRepeatMode(modeState.repeatMode));
	}

	function describeRepeatMode(repeatMode) {
		if (repeatMode === "song") return "this song";
		if (repeatMode === "all") return "all songs";
		if (repeatMode === "artist") return "this artist";
		if (repeatMode === "album") return "this album";
		return "off";
	}

	function renderVolume(volumeState) {
		const isSilent = volumeState.isMuted || volumeState.volume === 0;
		const volumeBar = elements["volume-bar"];
		const displayedVolume = isSilent ? 0 : volumeState.volume;
		volumeBar.value = Math.round(displayedVolume * 100);
		volumeBar.style.setProperty("--progress", displayedVolume * 100 + "%");
		setIcon(elements["mute-icon"], isSilent ? "volumeMuted" : "volume");
		elements["mute-button"].setAttribute("aria-label", isSilent ? "Unmute" : "Mute");
	}

	app.playerPanel = { init, showSong };
})((window.MusicPlayer = window.MusicPlayer || {}));
