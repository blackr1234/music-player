/*
 * YouTube-style ambient mode.
 *
 * The album art is shrunk onto a small canvas once and shown as a blurred full-page background image.
 * The page's foreground colour is taken from the art's dominant colour (same hue), then pushed lighter or
 * darker until it reaches a target contrast ratio against the backdrop, so it matches the art without
 * ever blending into it. The result is a still image: nothing animates continuously.
 */
(function (app) {
	"use strict";

	const SAMPLE_SIZE = 128; // the art is downscaled to this many pixels square
	const JPEG_QUALITY = 0.85;
	const BACKDROP_SIZE = 192; // size of the pre-blurred picture used as the background
	const BACKDROP_FILTER = "blur(10px) saturate(1.6)";
	const DECODE_TIMEOUT_MS = 1500;
	const DEFAULT_SCRIM_ALPHA = 0.3;
	const THEME_FADE_CLASS_MS = 1000; // a bit longer than --theme-duration (900ms) in base.css

	// Foreground tinting / contrast
	const FG_TARGET_CONTRAST = 4.5; // WCAG AA. Higher values push the text towards plain white/black
	const MAX_SCRIM_ALPHA = 0.7; // the (dark) overlay may get stronger when art is busy/bright, up to this
	const MAX_SCRIM_ALPHA_DARK_TEXT = 0.6;
	const SCRIM_STEP = 0.05;
	const STATS_SIZE = 32; // backdrop is re-sampled at this size to measure its brightest/darkest areas
	const LIGHT_EDGE_PERCENTILE = 0.85; // light text must stay readable over the brightest 10% of the backdrop
	const DARK_EDGE_PERCENTILE = 0.15; // dark text must stay readable over the darkest 10% of the backdrop
	const LABEL_BG_CONTRAST = 4.5; // sticky A-Z labels must stand out from the backdrop by at least this ratio
	const LABEL_SHIFT_STEP = 0.02;
	const LABEL_MAX_SHIFT = 0.16; // how far the label fill may drift from the foreground tone (towards the backdrop)
	const TONE_STEP = 0.01; // lightness step when searching for a passing tone
	const MAX_TINT_SATURATION = 0.95; // keeps the text colour from turning neon
	const MIN_TINT_SATURATION = 0.5; // coloured art never gets a washed-out tint
	const GREY_CHROMA = 24; // max-min of R,G,B below this: the art counts as greyscale and stays neutral
	const THEME_PROPERTIES = [
		"--fg",
		"--fg-muted",
		"--fg-faint",
		"--on-fg",
		"--surface",
		"--surface-hover",
		"--surface-active",
		"--border",
		"--scrim-alpha",
		"--scrim-rgb",
		"--label-bg",
		"--label-fg",
	];

	const BLACK = { r: 0, g: 0, b: 0 };
	const WHITE = { r: 255, g: 255, b: 255 };

	let rootElement = null;
	let layerElements = [];
	let visibleLayerIndex = 1;
	let latestRequestId = 0;
	let scrimAlpha = DEFAULT_SCRIM_ALPHA; // the CSS default; the live (adaptive) value is set per song
	let themeFadeTimer = 0;

	function init() {
		rootElement = document.getElementById("ambient");
		layerElements = Array.from(rootElement.querySelectorAll(".ambient__layer"));
		const alphaFromCss = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--scrim-alpha"));
		scrimAlpha = Number.isFinite(alphaFromCss) ? alphaFromCss : DEFAULT_SCRIM_ALPHA;
	}

	// ---------- Colour maths ----------

	function toLinearChannel(channel) {
		const unit = channel / 255;
		return unit <= 0.03928 ? unit / 12.92 : Math.pow((unit + 0.055) / 1.055, 2.4);
	}

	/** WCAG relative luminance, 0 (black) to 1 (white). */
	function getRelativeLuminance(color) {
		return (
			0.2126 * toLinearChannel(color.r) + 0.7152 * toLinearChannel(color.g) + 0.0722 * toLinearChannel(color.b)
		);
	}

	function blendColors(baseColor, overlayColor, overlayAlpha) {
		return {
			r: baseColor.r * (1 - overlayAlpha) + overlayColor.r * overlayAlpha,
			g: baseColor.g * (1 - overlayAlpha) + overlayColor.g * overlayAlpha,
			b: baseColor.b * (1 - overlayAlpha) + overlayColor.b * overlayAlpha,
		};
	}

	function getContrastRatio(firstLuminance, secondLuminance) {
		const lighter = Math.max(firstLuminance, secondLuminance);
		const darker = Math.min(firstLuminance, secondLuminance);
		return (lighter + 0.05) / (darker + 0.05);
	}

	/**
	 * Returns "light" (white text) or "dark" (black text).
	 * White text sits on a black-tinted backdrop and black text on a white-tinted one (the scrim),
	 * so each option is judged against the backdrop it would really get.
	 */
	function chooseTextMode(averageColor) {
		const backdropForWhiteText = blendColors(averageColor, BLACK, scrimAlpha);
		const backdropForBlackText = blendColors(averageColor, WHITE, scrimAlpha);
		const whiteTextContrast = getContrastRatio(1, getRelativeLuminance(backdropForWhiteText));
		const blackTextContrast = getContrastRatio(0, getRelativeLuminance(backdropForBlackText));
		return whiteTextContrast >= blackTextContrast ? "light" : "dark";
	}

	function clamp01(value) {
		return Math.min(1, Math.max(0, value));
	}

	function rgbToHsl(color) {
		const r = color.r / 255;
		const g = color.g / 255;
		const b = color.b / 255;
		const max = Math.max(r, g, b);
		const min = Math.min(r, g, b);
		const lightness = (max + min) / 2;
		const delta = max - min;
		if (delta === 0) {
			return { h: 0, s: 0, l: lightness };
		}
		const saturation = delta / (1 - Math.abs(2 * lightness - 1));
		let hue;
		if (max === r) {
			hue = ((g - b) / delta) % 6;
		} else if (max === g) {
			hue = (b - r) / delta + 2;
		} else {
			hue = (r - g) / delta + 4;
		}
		return { h: (hue * 60 + 360) % 360, s: saturation, l: lightness };
	}

	function hslToRgb(hue, saturation, lightness) {
		const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
		const huePrime = (((hue % 360) + 360) % 360) / 60;
		const second = chroma * (1 - Math.abs((huePrime % 2) - 1));
		const match = lightness - chroma / 2;
		let r = 0;
		let g = 0;
		let b = 0;
		if (huePrime < 1) {
			r = chroma;
			g = second;
		} else if (huePrime < 2) {
			r = second;
			g = chroma;
		} else if (huePrime < 3) {
			g = chroma;
			b = second;
		} else if (huePrime < 4) {
			g = second;
			b = chroma;
		} else if (huePrime < 5) {
			r = second;
			b = chroma;
		} else {
			r = chroma;
			b = second;
		}
		return { r: Math.round((r + match) * 255), g: Math.round((g + match) * 255), b: Math.round((b + match) * 255) };
	}

	function rgbString(color) {
		return color.r + "," + color.g + "," + color.b;
	}

	/**
	 * Starting from a tone of the given hue, moves the lightness towards white (wantLighter) or black
	 * until the contrast against the background luminance reaches the target. If even pure white/black
	 * is not enough, that is what comes back, because it is the best that can be done.
	 */
	function pickTone(hue, saturation, backgroundLuminance, wantLighter, startLightness) {
		const step = wantLighter ? TONE_STEP : -TONE_STEP;
		let lightness = startLightness;
		let tone = hslToRgb(hue, saturation, lightness);
		while (
			getContrastRatio(getRelativeLuminance(tone), backgroundLuminance) < FG_TARGET_CONTRAST &&
			lightness > 0 &&
			lightness < 1
		) {
			lightness = clamp01(lightness + step);
			tone = hslToRgb(hue, saturation, lightness);
		}
		return tone;
	}

	/** Luminance at the given percentile (0 to 1) of the backdrop once the scrim has been laid over it. */
	function getScrimmedLuminance(backdropPixels, scrimColor, alpha, percentile) {
		const luminances = backdropPixels
			.map(function (pixel) {
				return getRelativeLuminance(blendColors(pixel, scrimColor, alpha));
			})
			.sort(function (a, b) {
				return a - b;
			});
		return luminances[Math.min(luminances.length - 1, Math.floor(percentile * luminances.length))];
	}

	/**
	 * Builds the whole colour theme from the art:
	 *  - text mode (light/dark) as before, from the average colour;
	 *  - the scrim is strengthened if even pure white/black text would not reach the target on this art;
	 *  - the foreground is the art's dominant hue, shifted in lightness just enough to pass the target
	 *    against the brightest (light text) or darkest (dark text) part of the backdrop.
	 */
	function buildTheme(averageColor, dominantColor, backdropPixels) {
		const textMode = chooseTextMode(averageColor);
		const isLightText = textMode === "light";
		const dominant = rgbToHsl(dominantColor);
		const isGrey =
			Math.max(dominantColor.r, dominantColor.g, dominantColor.b) -
				Math.min(dominantColor.r, dominantColor.g, dominantColor.b) <
			GREY_CHROMA;
		const saturation = isGrey
			? Math.min(dominant.s, 0.1)
			: Math.min(MAX_TINT_SATURATION, Math.max(MIN_TINT_SATURATION, dominant.s * 1.15));

		// The overlay that holds the backdrop away from the text is a deep (or pale) shade of the art's own colour.
		const scrimColor = isLightText
			? hslToRgb(dominant.h, saturation * 0.7, 0.07)
			: hslToRgb(dominant.h, saturation * 0.5, 0.95);
		const percentile = isLightText ? LIGHT_EDGE_PERCENTILE : DARK_EDGE_PERCENTILE;

		// Keep a vivid tone (the art's own lightness, kept in a band) and fix contrast with the overlay first:
		// darker/paler overlay = more contrast, and the text keeps its colour. Only if the overlay hits its
		// cap does the text itself move towards white/black.
		const baseLightness = isLightText
			? Math.min(0.74, Math.max(0.62, dominant.l))
			: Math.min(0.3, Math.max(0.2, dominant.l));
		let foreground = hslToRgb(dominant.h, saturation, baseLightness);
		const maxAlpha = isLightText ? MAX_SCRIM_ALPHA : MAX_SCRIM_ALPHA_DARK_TEXT;

		let alpha = scrimAlpha;
		let edgeLuminance = getScrimmedLuminance(backdropPixels, scrimColor, alpha, percentile);
		while (
			getContrastRatio(getRelativeLuminance(foreground), edgeLuminance) < FG_TARGET_CONTRAST &&
			alpha + SCRIM_STEP <= maxAlpha + 1e-6
		) {
			alpha += SCRIM_STEP;
			edgeLuminance = getScrimmedLuminance(backdropPixels, scrimColor, alpha, percentile);
		}
		foreground = pickTone(dominant.h, saturation, edgeLuminance, isLightText, baseLightness);
		// Text drawn on top of foreground-coloured fills (buttons, chips): the opposite end, same hue.
		const onForeground = pickTone(
			dominant.h,
			saturation * 0.6,
			getRelativeLuminance(foreground),
			!isLightText,
			isLightText ? 0.12 : 0.92,
		);
		// Frosted panel tint: a very dark (or very light) version of the same hue.
		const surface = hslToRgb(dominant.h, saturation * 0.6, isLightText ? 0.1 : 0.96);

		// Sticky A-Z labels: a solid fill of the art's hue that clearly differs from the backdrop behind it.
		// It starts at the foreground tone (guaranteed to contrast) and drifts a little towards the backdrop
		// for a softer look, but never below LABEL_BG_CONTRAST against the backdrop's brightest/darkest areas.
		const foregroundLightness = rgbToHsl(foreground).l;
		let labelBackground = foreground;
		for (let shift = LABEL_SHIFT_STEP; shift <= LABEL_MAX_SHIFT + 1e-6; shift += LABEL_SHIFT_STEP) {
			const candidate = hslToRgb(
				dominant.h,
				saturation,
				clamp01(foregroundLightness + (isLightText ? -shift : shift)),
			);
			if (getContrastRatio(getRelativeLuminance(candidate), edgeLuminance) < LABEL_BG_CONTRAST) {
				break;
			}
			labelBackground = candidate;
		}
		const labelForeground = pickTone(
			dominant.h,
			saturation * 0.6,
			getRelativeLuminance(labelBackground),
			!isLightText,
			isLightText ? 0.1 : 0.94,
		);

		return {
			textMode: textMode,
			scrimAlpha: alpha,
			scrimColor: scrimColor,
			foreground: foreground,
			onForeground: onForeground,
			surface: surface,
			labelBackground: labelBackground,
			labelForeground: labelForeground,
			isLightText: isLightText,
		};
	}

	/**
	 * Turns the colour fade of list rows on for the length of one theme change only (see artist-panel.css).
	 * Rows skipped by content-visibility would otherwise replay the fade from the old theme when scrolled in.
	 */
	function beginThemeFade() {
		const root = document.documentElement;
		root.classList.add("is-theme-fading");
		clearTimeout(themeFadeTimer);
		themeFadeTimer = setTimeout(function () {
			root.classList.remove("is-theme-fading");
		}, THEME_FADE_CLASS_MS);
	}

	function applyTheme(theme) {
		beginThemeFade(); // must come before the properties change
		const style = document.documentElement.style;
		const fg = rgbString(theme.foreground);
		document.documentElement.dataset.textMode = theme.textMode;
		style.setProperty("--fg", "rgb(" + fg + ")");
		style.setProperty("--fg-muted", "rgba(" + fg + ", 0.78)");
		style.setProperty("--fg-faint", "rgba(" + fg + ", 0.3)");
		style.setProperty("--on-fg", "rgb(" + rgbString(theme.onForeground) + ")");
		style.setProperty(
			"--surface",
			"rgba(" + rgbString(theme.surface) + ", " + (theme.isLightText ? 0.4 : 0.45) + ")",
		);
		style.setProperty("--surface-hover", "rgba(" + fg + ", 0.1)");
		style.setProperty("--surface-active", "rgba(" + fg + ", 0.18)");
		style.setProperty("--border", "rgba(" + fg + ", 0.16)");
		style.setProperty("--scrim-alpha", String(theme.scrimAlpha));
		style.setProperty("--scrim-rgb", rgbString(theme.scrimColor));
		style.setProperty("--label-bg", "rgba(" + rgbString(theme.labelBackground) + ", 0.94)");
		style.setProperty("--label-fg", "rgb(" + rgbString(theme.labelForeground) + ")");
	}

	function clearTheme() {
		beginThemeFade();
		THEME_PROPERTIES.forEach(function (name) {
			document.documentElement.style.removeProperty(name);
		});
	}

	// ---------- Image sampling ----------

	function loadImage(imageUrl) {
		return new Promise(function (resolve, reject) {
			const image = new Image();
			image.onload = function () {
				resolve(image);
			};
			image.onerror = reject;
			image.src = imageUrl;
		});
	}

	/** Centre-crops the image to a square and draws it on a small canvas. */
	function drawSquareSample(image) {
		const canvas = document.createElement("canvas");
		canvas.width = SAMPLE_SIZE;
		canvas.height = SAMPLE_SIZE;
		const context = canvas.getContext("2d", { willReadFrequently: true });
		const side = Math.min(image.naturalWidth, image.naturalHeight);
		const sourceX = (image.naturalWidth - side) / 2;
		const sourceY = (image.naturalHeight - side) / 2;
		context.imageSmoothingQuality = "high";
		context.drawImage(image, sourceX, sourceY, side, side, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
		return { canvas: canvas, context: context };
	}

	function calculateAverageColor(context) {
		const pixels = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
		const pixelCount = pixels.length / 4;
		let red = 0;
		let green = 0;
		let blue = 0;
		for (let offset = 0; offset < pixels.length; offset += 4) {
			red += pixels[offset];
			green += pixels[offset + 1];
			blue += pixels[offset + 2];
		}
		return { r: Math.round(red / pixelCount), g: Math.round(green / pixelCount), b: Math.round(blue / pixelCount) };
	}

	/**
	 * The "major" colour: pixels are grouped into coarse colour buckets and the heaviest bucket wins.
	 * Saturated, mid-tone pixels count more than near-black, near-white or grey ones, so a mostly black
	 * cover with a red logo gives red, not black. Greyscale art falls back to its dominant grey.
	 */
	function findDominantColor(context) {
		const pixels = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
		const bucketCount = 4096; // 16 levels per channel
		const weights = new Float64Array(bucketCount);
		const counts = new Float64Array(bucketCount);
		const sums = new Float64Array(bucketCount * 3);
		for (let offset = 0; offset < pixels.length; offset += 4) {
			const red = pixels[offset];
			const green = pixels[offset + 1];
			const blue = pixels[offset + 2];
			const hsl = rgbToHsl({ r: red, g: green, b: blue });
			const midtone = 1 - Math.pow(Math.abs(2 * hsl.l - 1), 3);
			const key = ((red >> 4) << 8) | ((green >> 4) << 4) | (blue >> 4);
			weights[key] += (0.3 + hsl.s) * (0.1 + midtone);
			counts[key] += 1;
			sums[key * 3] += red;
			sums[key * 3 + 1] += green;
			sums[key * 3 + 2] += blue;
		}
		let bestKey = 0;
		for (let key = 1; key < bucketCount; key += 1) {
			if (weights[key] > weights[bestKey]) {
				bestKey = key;
			}
		}
		const count = counts[bestKey] || 1;
		return {
			r: Math.round(sums[bestKey * 3] / count),
			g: Math.round(sums[bestKey * 3 + 1] / count),
			b: Math.round(sums[bestKey * 3 + 2] / count),
		};
	}

	/** The finished backdrop (blur and saturation included) as a short list of pixels, to measure what text sits on. */
	function readBackdropPixels(backdropCanvas) {
		const canvas = document.createElement("canvas");
		canvas.width = STATS_SIZE;
		canvas.height = STATS_SIZE;
		const context = canvas.getContext("2d", { willReadFrequently: true });
		context.drawImage(backdropCanvas, 0, 0, STATS_SIZE, STATS_SIZE);
		const data = context.getImageData(0, 0, STATS_SIZE, STATS_SIZE).data;
		const pixels = [];
		for (let offset = 0; offset < data.length; offset += 4) {
			pixels.push({ r: data[offset], g: data[offset + 1], b: data[offset + 2] });
		}
		return pixels;
	}

	// ---------- Applying the look ----------

	/**
	 * Blur and saturation are baked into a small canvas once, so the page only has to fade a
	 * plain picture (cheap, runs on the GPU) instead of re-blurring two huge layers every frame.
	 * Browsers without canvas filters fall back to the same effect done in CSS.
	 */
	function renderBackdrop(sampleCanvas) {
		const canvas = document.createElement("canvas");
		canvas.width = BACKDROP_SIZE;
		canvas.height = BACKDROP_SIZE;
		const context = canvas.getContext("2d");
		const canFilter = "filter" in context;
		if (canFilter) {
			context.filter = BACKDROP_FILTER;
		}
		context.imageSmoothingQuality = "high";
		// Drawn slightly oversized so the blur does not fade to transparent at the edges.
		const margin = BACKDROP_SIZE * 0.12;
		context.drawImage(sampleCanvas, -margin, -margin, BACKDROP_SIZE + margin * 2, BACKDROP_SIZE + margin * 2);
		return { canvas: canvas, url: canvas.toDataURL("image/jpeg", JPEG_QUALITY), needsCssFilter: !canFilter };
	}

	/** Resolves once the browser has decoded the picture, so the fade never starts on a half-ready image. */
	function decodeImage(imageUrl) {
		const image = new Image();
		image.src = imageUrl;
		const decoded = image.decode ? image.decode() : Promise.resolve();
		const timeout = new Promise(function (resolve) {
			setTimeout(resolve, DECODE_TIMEOUT_MS);
		});
		return Promise.race([decoded, timeout]).catch(function () {});
	}

	/** Puts the picture on the hidden layer and cross-fades to it (one-off transition, not a loop). */
	function showBackdrop(backdropImageUrl, averageColor, needsCssFilter) {
		rootElement.classList.toggle("ambient--css-filter", needsCssFilter);
		visibleLayerIndex = 1 - visibleLayerIndex;
		const incomingLayer = layerElements[visibleLayerIndex];
		const outgoingLayer = layerElements[1 - visibleLayerIndex];

		incomingLayer.style.backgroundImage = 'url("' + backdropImageUrl + '")';
		incomingLayer.classList.add("is-visible");
		outgoingLayer.classList.remove("is-visible");

		rootElement.style.setProperty(
			"--ambient-color",
			"rgb(" + averageColor.r + "," + averageColor.g + "," + averageColor.b + ")",
		);
		rootElement.classList.add("ambient--active");
	}

	async function applyFromImageUrl(imageUrl) {
		const requestId = ++latestRequestId; // ignore results of older, slower requests
		try {
			const image = await loadImage(imageUrl);
			if (requestId !== latestRequestId) {
				return;
			}
			const sample = drawSquareSample(image);
			const averageColor = calculateAverageColor(sample.context);
			const dominantColor = findDominantColor(sample.context);
			const backdrop = renderBackdrop(sample.canvas);
			const theme = buildTheme(averageColor, dominantColor, readBackdropPixels(backdrop.canvas));
			await decodeImage(backdrop.url);
			if (requestId !== latestRequestId) {
				return;
			}
			showBackdrop(backdrop.url, averageColor, backdrop.needsCssFilter);
			applyTheme(theme);
		} catch (error) {
			console.warn("[ambient-mode v9] could not theme from album art:", error);
			if (requestId === latestRequestId) {
				reset();
			}
		}
	}

	/** Back to the default dark look (nothing playing, or the song has no album art). */
	function reset() {
		latestRequestId += 1;
		layerElements.forEach(function (layer) {
			layer.classList.remove("is-visible");
		});
		rootElement.classList.remove("ambient--active");
		rootElement.style.removeProperty("--ambient-color");
		clearTheme();
		document.documentElement.dataset.textMode = "light";
	}

	app.ambientMode = { init, applyFromImageUrl, reset };
})((window.MusicPlayer = window.MusicPlayer || {}));
