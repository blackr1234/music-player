/* Left section: artists grouped by first letter, with the alphabet rail kept in sync. */
(function (app) {
	"use strict";

	const { createElement } = app.dom;
	const { formatCount, hashString } = app.textUtils;

	const MAX_STAGGERED_GROUPS = 10;
	const ACTIVE_LETTER_OFFSET_PIXELS = 24;
	const PROGRAMMATIC_SCROLL_SETTLE_MILLISECONDS = 150;

	const elements = {};
	const artistsByButton = new WeakMap();
	const artistButtonsByName = new Map();
	const groupElementsByLabel = new Map();
	let groupLabels = [];
	let selectedButton = null;
	let handleArtistSelected = function () {};

	let isScrollTrackingPaused = false;
	let resumeScrollTrackingTimerId = null;
	let isScrollFramePending = false;

	function init(options) {
		handleArtistSelected = options.onArtistSelected;
		elements.scroll = document.getElementById("artist-scroll");
		elements.list = document.getElementById("artist-list");
		elements.search = document.getElementById("library-search");
		elements.searchClear = document.getElementById("library-search-clear");
		elements.search.addEventListener("input", debounce(handleSearchInput, 120));
		elements.search.addEventListener("input", updateSearchClearButton);
		elements.searchClear.addEventListener("click", function () {
			clearSearch();
			elements.search.focus();
		});

		elements.list.addEventListener("click", handleListClick);
		elements.scroll.addEventListener("scroll", handleListScroll, { passive: true });
		app.alphabetIndex.init({ onLetterChosen: scrollToGroup });
	}

	function showLibrary(library) {
		elements.search.value = "";
		updateSearchClearButton();
		groupElementsByLabel.clear();
		artistButtonsByName.clear();
		selectedButton = null;
		groupLabels = library.artistGroups.map(function (group) {
			return group.label;
		});

		const groupElements = library.artistGroups.map(createGroupElement);
		elements.list.replaceChildren.apply(elements.list, groupElements);
		elements.scroll.scrollTop = 0;

		app.alphabetIndex.render(groupLabels);
		updateActiveLetter();
	}

	// ---------- Building the list ----------

	function createGroupElement(group, groupIndex) {
		const groupElement = createElement("li", "artist-group fade-up");
		groupElement.style.setProperty("--stagger-index", String(Math.min(groupIndex, MAX_STAGGERED_GROUPS)));
		groupElement.appendChild(createElement("div", "artist-group__label", group.label));

		const artistList = createElement("ul", "artist-group__items");
		group.artists.forEach(function (artist) {
			const item = createElement("li");
			item.appendChild(createArtistButton(artist));
			artistList.appendChild(item);
		});
		groupElement.appendChild(artistList);

		groupElementsByLabel.set(group.label, groupElement);
		return groupElement;
	}

	function createArtistButton(artist) {
		const button = createElement("button", "artist-item");
		button.type = "button";

		const avatar = createElement("span", "artist-item__avatar", artist.groupLabel);
		avatar.style.setProperty("--avatar-hue", String(hashString(artist.name) % 360));
		// Use the first album that actually has cover art; if none has, fall back to the first album.
		const coverAlbum =
			artist.albums.find(function (album) {
				return album.coverFile;
			}) || artist.albums[0];
		if (coverAlbum) {
			avatar.replaceChildren(app.coverArt.createCoverElement(coverAlbum));
			avatar.classList.add("artist-item__avatar--cover");
		}

		button.appendChild(avatar);
		button.appendChild(createElement("span", "artist-item__name", artist.name));
		button.appendChild(createElement("span", "artist-item__count", String(artist.albums.length)));
		button.title = artist.name + " · " + formatCount(artist.albums.length, "album");
		button.dataset.searchText = [artist.name]
			.concat(
				artist.albums.reduce(function (names, album) {
					return names.concat(
						[album.name],
						album.songs.map(function (song) {
							return song.title;
						}),
					);
				}, []),
			)
			.join(" ")
			.toLocaleLowerCase();

		artistsByButton.set(button, artist);
		artistButtonsByName.set(artist.name, button);
		return button;
	}

	// ---------- Fuzzy library search ----------

	function editDistance(first, second) {
		const row = Array.from({ length: second.length + 1 }, function (_, index) {
			return index;
		});
		for (let i = 1; i <= first.length; i++) {
			let diagonal = row[0];
			row[0] = i;
			for (let j = 1; j <= second.length; j++) {
				const above = row[j];
				row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (first[i - 1] === second[j - 1] ? 0 : 1));
				diagonal = above;
			}
		}
		return row[second.length];
	}

	function debounce(fn, delay) {
		let timerId = null;
		return function () {
			clearTimeout(timerId);
			timerId = setTimeout(fn, delay);
		};
	}

	const wordsCache = new WeakMap(); // button -> its search text split into words (computed once)

	function fuzzyMatch(haystack, query, button) {
		if (haystack.includes(query)) return true;
		let words = wordsCache.get(button);
		if (!words) {
			words = haystack.split(/\s+/);
			wordsCache.set(button, words);
		}
		return words.some(function (word) {
			if (word.length < 3 || query.length < 3) return false;
			const distance = editDistance(word.slice(0, Math.max(query.length + 1, 4)), query);
			return distance <= (query.length >= 7 ? 2 : 1);
		});
	}

	function handleSearchInput() {
		const query = elements.search.value.trim().toLocaleLowerCase();
		elements.list.querySelectorAll(".artist-item").forEach(function (button) {
			const matches = !query || fuzzyMatch(button.dataset.searchText || "", query, button);
			button.closest("li").hidden = !matches;
		});
		elements.list.querySelectorAll(".artist-group").forEach(function (group) {
			group.hidden = !group.querySelector(".artist-group__items li:not([hidden])");
		});
		if (query) {
			const firstVisible = elements.list.querySelector(".artist-item:not([hidden])");
			if (firstVisible) firstVisible.scrollIntoView({ block: "nearest" });
		}
	}

	function updateSearchClearButton() {
		elements.searchClear.hidden = elements.search.value === "";
	}

	/** Empties the search box and shows the whole library again. */
	function clearSearch() {
		elements.search.value = "";
		updateSearchClearButton();
		handleSearchInput();
	}

	/** Centres the artist in the list. Done twice because the freshly un-hidden groups may still be estimating their height. */
	function scrollArtistIntoView(button) {
		pauseScrollTracking();
		const centre = function () {
			button.scrollIntoView({ block: "center", behavior: "auto" });
		};
		centre();
		requestAnimationFrame(function () {
			centre();
			updateActiveLetter();
		});
	}

	// ---------- Selecting an artist (single click) ----------

	function handleListClick(event) {
		const button = event.target.closest(".artist-item");
		if (!button) {
			return;
		}
		if (selectedButton) {
			selectedButton.classList.remove("is-selected");
			selectedButton.removeAttribute("aria-current");
		}
		selectedButton = button;
		button.classList.add("is-selected");
		button.setAttribute("aria-current", "true");
		handleArtistSelected(artistsByButton.get(button));

		// Picked from filtered search results: reset the search and jump to the artist in the full list.
		if (elements.search.value !== "") {
			clearSearch();
			scrollArtistIntoView(button);
		}
	}

	// ---------- Alphabet jumping and tracking ----------

	function scrollToGroup(label, scrollBehavior) {
		const groupElement = groupElementsByLabel.get(label);
		if (!groupElement) {
			return;
		}
		pauseScrollTracking();
		elements.scroll.scrollTo({ top: groupElement.offsetTop, behavior: scrollBehavior });
	}

	/** While we scroll programmatically the rail keeps the letter the user chose. */
	function pauseScrollTracking() {
		isScrollTrackingPaused = true;
		clearTimeout(resumeScrollTrackingTimerId);
		resumeScrollTrackingTimerId = setTimeout(resumeScrollTracking, PROGRAMMATIC_SCROLL_SETTLE_MILLISECONDS);
	}

	function resumeScrollTracking() {
		isScrollTrackingPaused = false;
	}

	function handleListScroll() {
		if (isScrollTrackingPaused) {
			pauseScrollTracking(); // still scrolling: extend the pause until it settles
			return;
		}
		if (isScrollFramePending) {
			return;
		}
		isScrollFramePending = true;
		requestAnimationFrame(function () {
			isScrollFramePending = false;
			updateActiveLetter();
		});
	}

	/** The active letter is the last group whose top has scrolled past the top edge. */
	function updateActiveLetter() {
		const scrollTop = elements.scroll.scrollTop;
		let activeLabel = groupLabels[0];
		groupLabels.forEach(function (label) {
			if (groupElementsByLabel.get(label).offsetTop <= scrollTop + ACTIVE_LETTER_OFFSET_PIXELS) {
				activeLabel = label;
			}
		});
		app.alphabetIndex.setActiveLabel(activeLabel);
	}

	function selectArtist(artist) {
		const button = artist && artistButtonsByName.get(artist.name);
		if (button) {
			button.scrollIntoView({ block: "nearest", behavior: "smooth" });
			button.click();
		}
	}

	app.artistPanel = { init, showLibrary, selectArtist };
})((window.MusicPlayer = window.MusicPlayer || {}));
