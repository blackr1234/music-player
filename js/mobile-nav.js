/* Phone layout navigation. On narrow screens only one section is visible at a time
   (artists -> albums -> player); this module tracks that "view", wires the back buttons,
   the browser/Android back gesture and the mini player bar. On wide screens it does nothing visible. */
(function (app) {
	"use strict";

	const LEVELS = { artists: 0, albums: 1, player: 2 };
	const MOBILE_QUERY = window.matchMedia("(max-width: 760px)");

	let appElement = null;
	let currentView = "artists";
	let handleDesktopClose = function () {};
	const elements = {};

	function init(options) {
		handleDesktopClose = options.onDesktopClose;
		appElement = document.getElementById("app");
		["albums-back-button", "player-back-button", "close-albums-button", "mini-player-open", "mini-player-toggle", "mini-player-cover", "mini-player-title", "mini-player-artist", "mini-player-icon"].forEach(function (id) {
			elements[id] = document.getElementById(id);
		});

		elements["albums-back-button"].addEventListener("click", goBack);
		elements["player-back-button"].addEventListener("click", goBack);
		elements["close-albums-button"].addEventListener("click", function () {
			if (MOBILE_QUERY.matches) goBack();
			else handleDesktopClose();
		});
		elements["mini-player-open"].addEventListener("click", function () {
			show("player");
		});
		elements["mini-player-toggle"].addEventListener("click", app.audioPlayer.togglePlayPause);
		app.audioPlayer.on("playstatechange", renderPlayState);

		history.replaceState({ view: "artists" }, "");
		window.addEventListener("popstate", function (event) {
			render((event.state && event.state.view) || "artists");
		});
	}

	function render(view) {
		currentView = view;
		appElement.dataset.view = view;
	}

	/** Moves to a view. Going deeper adds a history entry so the phone's back gesture steps back. */
	function show(view) {
		if (view === currentView) return;
		if (LEVELS[view] > LEVELS[currentView]) history.pushState({ view: view }, "");
		else history.replaceState({ view: view }, "");
		render(view);
	}

	function goBack() {
		const parent = currentView === "player" ? "albums" : "artists";
		if (history.state && history.state.view === currentView && LEVELS[currentView] > 0) {
			history.back();
		} else {
			show(parent);
		}
	}

	function renderPlayState(isPlaying) {
		app.dom.setIcon(elements["mini-player-icon"], isPlaying ? "pause" : "play");
		elements["mini-player-toggle"].setAttribute("aria-label", isPlaying ? "Pause" : "Play");
	}

	/** Updates the mini player bar; null clears it and leaves the player view if it is open. */
	function showSong(song) {
		if (!song) {
			elements["mini-player-cover"].replaceChildren();
			elements["mini-player-title"].textContent = "";
			elements["mini-player-artist"].textContent = "";
			if (currentView === "player") show("albums");
			return;
		}
		elements["mini-player-title"].textContent = song.title;
		elements["mini-player-artist"].textContent = song.album.artistName;
		elements["mini-player-cover"].replaceChildren(app.coverArt.createCoverElement(song.album));
	}

	app.mobileNav = { init, show, showSong };
})((window.MusicPlayer = window.MusicPlayer || {}));
