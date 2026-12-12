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
	const artistButtons = new Map(); // artist object -> button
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
		artistButtons.clear();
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
		const songCount = artist.albums.reduce(function (total, album) {
			return total + album.songs.length;
		}, 0);
		button.appendChild(createElement("span", "artist-item__count", String(songCount)));
		button.title = artist.name + " · " + formatCount(songCount, "song");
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
		artistButtons.set(artist, button);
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
			if (firstVisible) scrollArtistIntoView(firstVisible, "auto");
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

	/** Distance from the top of the scroll content to the top of el. Ignores transforms (entrance animations). */
	function contentOffsetTop(el) {
		let top = 0;
		let node = el;
		while (node && node !== elements.scroll) {
			top += node.offsetTop;
			node = node.offsetParent;
		}
		if (node) return top;
		// offsetParent chain skipped the scroller: fall back to bounding rects
		return el.getBoundingClientRect().top - elements.scroll.getBoundingClientRect().top + elements.scroll.scrollTop;
	}

	/**
	 * Scrolls so the artist button sits at the vertical centre of the list.
	 * Groups and rows render at real height while scrolling (is-measuring) because their off-screen height
	 * estimates would otherwise make the target drift; the CSS remembers the real sizes afterwards.
	 */
	function scrollArtistIntoView(button, behavior) {
		const scroller = elements.scroll;
		const list = elements.list;

		function centredTop() {
			const target = contentOffsetTop(button) + button.offsetHeight / 2 - scroller.clientHeight / 2;
			return Math.min(Math.max(0, target), Math.max(0, scroller.scrollHeight - scroller.clientHeight));
		}

		pauseScrollTracking();
		list.classList.add("is-measuring");
		scroller.style.overflowAnchor = "none";

		let settleTimerId = null;
		function finish() {
			clearTimeout(settleTimerId);
			scroller.removeEventListener("scroll", onScroll);
			scroller.removeEventListener("scrollend", finish);
			// Layout can still be settling (just-loaded library, panels animating): re-centre over a few frames.
			let framesLeft = 3;
			function recentre() {
				if (Math.abs(centredTop() - scroller.scrollTop) > 1) {
					scroller.scrollTo({ top: centredTop(), behavior: "auto" });
				}
				if (--framesLeft > 0) {
					requestAnimationFrame(recentre);
				} else {
					list.classList.remove("is-measuring");
					scroller.style.overflowAnchor = "";
					pauseScrollTracking();
					updateActiveLetter();
				}
			}
			recentre();
		}
		// Fallback for browsers without scrollend: finish once scrolling has been idle for a moment.
		function onScroll() {
			clearTimeout(settleTimerId);
			settleTimerId = setTimeout(finish, 120);
		}

		const targetTop = centredTop();
		if (behavior !== "smooth" || Math.abs(targetTop - scroller.scrollTop) <= 1) {
			scroller.scrollTo({ top: targetTop, behavior: "auto" });
			finish();
			return;
		}
		scroller.addEventListener("scroll", onScroll, { passive: true });
		scroller.addEventListener("scrollend", finish);
		scroller.scrollTo({ top: targetTop, behavior: "smooth" });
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
			scrollArtistIntoView(button, "auto");
		}
	}

	// ---------- Alphabet jumping and tracking ----------

	function scrollToGroup(label, scrollBehavior) {
		const groupElement = groupElementsByLabel.get(label);
		if (!groupElement) {
			return;
		}
		pauseScrollTracking();
		// Centre the group's letter heading vertically in the list.
		const labelElement = groupElement.querySelector(".artist-group__label");
		const labelHeight = labelElement ? labelElement.offsetHeight : 0;
		const top = groupElement.offsetTop + labelHeight / 2 - elements.scroll.clientHeight / 2;
		elements.scroll.scrollTo({ top: Math.max(0, top), behavior: scrollBehavior });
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

	/** The active letter is the last group whose top has reached the vertical centre of the list (where jumps land). */
	function updateActiveLetter() {
		const centreLine = elements.scroll.scrollTop + elements.scroll.clientHeight / 2;
		let activeLabel = groupLabels[0];
		groupLabels.forEach(function (label) {
			if (groupElementsByLabel.get(label).offsetTop <= centreLine + ACTIVE_LETTER_OFFSET_PIXELS) {
				activeLabel = label;
			}
		});
		app.alphabetIndex.setActiveLabel(activeLabel);
	}

	function selectArtist(artist) {
		const button = artist && artistButtons.get(artist);
		if (button) {
			scrollArtistIntoView(button, "smooth");
			button.click();
		}
	}

	app.artistPanel = { init, showLibrary, selectArtist };
})((window.MusicPlayer = window.MusicPlayer || {}));
