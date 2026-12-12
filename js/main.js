/* Application start-up: wires the modules together. */
(function (app) {
	"use strict";

	const BASE_PAGE_TITLE = "Folder Music Player";

	let appElement = null;
	let currentLibrary = null;

	function startApp() {
		appElement = document.getElementById("app");

		app.icons.applyToDocument();
		app.toast.init();
		app.ambientMode.init();

		app.mobileNav.init({ onDesktopClose: closeAlbumsPanel });
		app.albumPanel.init({ onSongActivated: playSongFromAlbum });
		app.artistPanel.init({ onArtistSelected: handleArtistSelected });
		app.mediaSession.init();
		app.dropzone.init({ onFolderChosen: loadLibraryFromSource });
		appElement.classList.add("app--albums-closed");

		app.playbackStorage.init(); // restores volume, shuffle and repeat before the player renders
		app.playerPanel.init();
		app.audioPlayer.on("songchange", handleSongChange);
		app.audioPlayer.on("playbackerror", handlePlaybackError);
	}

	// ---------- Loading a collection ----------

	async function loadLibraryFromSource(source) {
		app.dropzone.showScanning();
		try {
			const library =
				source.type === "folders"
					? await app.libraryScanner.scanDroppedFolders(source.folders, app.dropzone.updateScanProgress)
					: await app.libraryScanner.scanSelectedFiles(source.files, app.dropzone.updateScanProgress);

			if (library.songCount === 0) {
				app.dropzone.showNothingFound();
				return;
			}
			installLibrary(library);
		} catch (error) {
			console.error("Could not read the folder", error);
			app.dropzone.showError(
				"Could not read that folder (" + error.name + '). Try the "Choose folder" button instead.',
			);
		}
	}

	function installLibrary(library) {
		const savedSong = app.playbackStorage.findSavedSong(library);
		app.playbackStorage.pauseTimeSaving(); // stopping the old song must not erase the saved position
		app.audioPlayer.stop();
		if (currentLibrary) {
			app.coverArt.releaseCoverUrls(currentLibrary);
		}
		currentLibrary = library;
		app.mobileNav.show("artists");
		app.audioPlayer.setLibrarySongs(
			library.artists.reduce(function (allSongs, artist) {
				artist.albums.forEach(function (album) {
					allSongs.push.apply(allSongs, album.songs);
				});
				return allSongs;
			}, []),
		);

		app.artistPanel.showLibrary(library);
		app.albumPanel.showNothingSelected();

		appElement.classList.remove("app--empty");
		app.dropzone.markLibraryLoaded();
		app.dropzone.hide();

		if (savedSong) {
			restoreSavedSong(savedSong);
		} else {
			app.playbackStorage.resumeTimeSaving();
		}
	}

	/** Shows the song from the previous session, paused, at its saved position. */
	function restoreSavedSong(savedSong) {
		const album = savedSong.song.album;
		appElement.classList.remove("app--albums-closed");
		appElement.classList.add("app--player-open");
		app.artistPanel.selectArtist(album.artist);
		app.audioPlayer.restoreQueue(
			album.songs,
			album.songs.indexOf(savedSong.song),
			savedSong.time,
			app.playbackStorage.resumeTimeSaving,
		);
		app.albumPanel.scrollToAlbum(album);
	}

	// ---------- Playback reactions ----------

	function handleArtistSelected(artist) {
		appElement.classList.remove("app--albums-closed");
		app.albumPanel.showArtist(artist);
		app.mobileNav.show("albums");
	}

	function closeAlbumsPanel() {
		// The centre panel is only closable when no song is open in the player.
		if (appElement.classList.contains("app--song-open")) return;
		appElement.classList.add("app--albums-closed");
	}

	function playSongFromAlbum(albumSongs, songIndex) {
		appElement.classList.remove("app--albums-closed");
		appElement.classList.add("app--player-open");
		app.audioPlayer.playQueue(albumSongs, songIndex);
		app.mobileNav.show("player");
	}

	function handleSongChange(song) {
		app.albumPanel.setPlayingSong(song);
		app.mediaSession.showSong(song);

		if (!song) {
			appElement.classList.remove("app--player-open", "app--song-open");
			app.ambientMode.reset();
			document.title = BASE_PAGE_TITLE;
			app.mobileNav.showSong(null);
			return;
		}

		appElement.classList.add("app--song-open");
		app.playerPanel.showSong(song);
		app.mobileNav.showSong(song);
		document.title = song.title + " · " + song.album.artistName;

		// Real album art, or the generated placeholder colours when the album has none.
		app.ambientMode.applyFromImageUrl(app.coverArt.getThemeImageUrl(song.album));
	}

	function handlePlaybackError(song) {
		const songName = song ? '"' + song.title + '"' : "this song";
		app.toast.show("Your browser could not play " + songName + ".");
	}

	document.addEventListener("DOMContentLoaded", startApp);
})((window.MusicPlayer = window.MusicPlayer || {}));
