/* Pure text helpers: sorting, grouping labels, titles, time formatting. */
(function (app) {
	"use strict";

	// numeric: "Track 2" sorts before "Track 10"; base: case/accent-insensitive
	const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

	function compareNames(firstName, secondName) {
		return nameCollator.compare(firstName, secondName);
	}

	/** "Beyoncé" -> "B", "2Pac" -> "#", "周杰倫" -> "周". */
	function getInitialGroupLabel(name) {
		const firstCharacter = Array.from(name.trim())[0] || "";
		const withoutAccents = firstCharacter.normalize("NFD").replace(/[̀-ͯ]/g, "");
		const baseCharacter = Array.from(withoutAccents.toUpperCase())[0] || "";
		return /^\p{L}$/u.test(baseCharacter) ? baseCharacter : "#";
	}

	/** Group order: "#" first, then A-Z, then every other script. */
	function compareGroupLabels(firstLabel, secondLabel) {
		function getRank(label) {
			if (label === "#") return 0;
			return /^[A-Z]$/.test(label) ? 1 : 2;
		}
		return getRank(firstLabel) - getRank(secondLabel) || nameCollator.compare(firstLabel, secondLabel);
	}

	/**
	 * "01 - Intro.flac" -> "Intro". A bare number followed by a space ("21 Guns")
	 * is treated as a track number only when it has two or more digits.
	 */
	function createSongTitle(fileName) {
		const nameWithoutExtension = fileName.replace(/\.[^.]+$/, "");
		const withoutTrackNumber = nameWithoutExtension.replace(/^\d{1,3}\s*[-._)]\s*|^\d{2,3}\s+/, "");
		return withoutTrackNumber.trim() || nameWithoutExtension;
	}

	function extractTrackNumber(filename) {
		const match = filename.match(/^(\d+)[. -]\s*/);
		return match ? Number(match[1]) : null;
	}

	function formatTime(totalSeconds) {
		if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
			return "0:00";
		}
		const roundedSeconds = Math.floor(totalSeconds);
		const hours = Math.floor(roundedSeconds / 3600);
		const minutes = Math.floor((roundedSeconds % 3600) / 60);
		const seconds = String(roundedSeconds % 60).padStart(2, "0");
		return hours > 0 ? hours + ":" + String(minutes).padStart(2, "0") + ":" + seconds : minutes + ":" + seconds;
	}

	function formatCount(count, singularWord) {
		return count + " " + singularWord + (count === 1 ? "" : "s");
	}

	/** Stable number from a string, used to pick placeholder colours. */
	function hashString(text) {
		let hash = 0;
		for (let index = 0; index < text.length; index++) {
			hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
		}
		return hash;
	}

	app.textUtils = {
		compareNames,
		getInitialGroupLabel,
		compareGroupLabels,
		createSongTitle,
		extractTrackNumber,
		formatTime,
		formatCount,
		hashString,
	};
})((window.MusicPlayer = window.MusicPlayer || {}));
