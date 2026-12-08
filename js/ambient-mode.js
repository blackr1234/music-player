/*
 * YouTube-style ambient mode.
 *
 * The album art is shrunk onto a small canvas once, shown as a blurred full-page background image,
 * and the page text switches between white and black depending on which contrasts better with the
 * picture's average colour. The result is a still image: nothing animates continuously.
 */
(function (app) {
  'use strict';

  const SAMPLE_SIZE = 128;       // the art is downscaled to this many pixels square
  const JPEG_QUALITY = 0.85;
  const BACKDROP_SIZE = 192;     // size of the pre-blurred picture used as the background
  const BACKDROP_FILTER = 'blur(10px) saturate(1.6)';
  const DECODE_TIMEOUT_MS = 1500;
  const DEFAULT_SCRIM_ALPHA = 0.3;

  const BLACK = { r: 0, g: 0, b: 0 };
  const WHITE = { r: 255, g: 255, b: 255 };

  let rootElement = null;
  let layerElements = [];
  let visibleLayerIndex = 1;
  let latestRequestId = 0;
  let scrimAlpha = DEFAULT_SCRIM_ALPHA;

  function init() {
    rootElement = document.getElementById('ambient');
    layerElements = Array.from(rootElement.querySelectorAll('.ambient__layer'));
    const alphaFromCss = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--scrim-alpha'));
    scrimAlpha = Number.isFinite(alphaFromCss) ? alphaFromCss : DEFAULT_SCRIM_ALPHA;
  }

  // ---------- Colour maths ----------

  function toLinearChannel(channel) {
    const unit = channel / 255;
    return unit <= 0.03928 ? unit / 12.92 : Math.pow((unit + 0.055) / 1.055, 2.4);
  }

  /** WCAG relative luminance, 0 (black) to 1 (white). */
  function getRelativeLuminance(color) {
    return 0.2126 * toLinearChannel(color.r) + 0.7152 * toLinearChannel(color.g) + 0.0722 * toLinearChannel(color.b);
  }

  function blendColors(baseColor, overlayColor, overlayAlpha) {
    return {
      r: baseColor.r * (1 - overlayAlpha) + overlayColor.r * overlayAlpha,
      g: baseColor.g * (1 - overlayAlpha) + overlayColor.g * overlayAlpha,
      b: baseColor.b * (1 - overlayAlpha) + overlayColor.b * overlayAlpha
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
    return whiteTextContrast >= blackTextContrast ? 'light' : 'dark';
  }

  // ---------- Image sampling ----------

  function loadImage(imageUrl) {
    return new Promise(function (resolve, reject) {
      const image = new Image();
      image.onload = function () { resolve(image); };
      image.onerror = reject;
      image.src = imageUrl;
    });
  }

  /** Centre-crops the image to a square and draws it on a small canvas. */
  function drawSquareSample(image) {
    const canvas = document.createElement('canvas');
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    const sourceX = (image.naturalWidth - side) / 2;
    const sourceY = (image.naturalHeight - side) / 2;
    context.imageSmoothingQuality = 'high';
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

  // ---------- Applying the look ----------

  function setTextMode(textMode) {
    document.documentElement.dataset.textMode = textMode;
  }

  /**
   * Blur and saturation are baked into a small canvas once, so the page only has to fade a
   * plain picture (cheap, runs on the GPU) instead of re-blurring two huge layers every frame.
   * Browsers without canvas filters fall back to the same effect done in CSS.
   */
  function renderBackdrop(sampleCanvas) {
    const canvas = document.createElement('canvas');
    canvas.width = BACKDROP_SIZE;
    canvas.height = BACKDROP_SIZE;
    const context = canvas.getContext('2d');
    const canFilter = 'filter' in context;
    if (canFilter) {
      context.filter = BACKDROP_FILTER;
    }
    context.imageSmoothingQuality = 'high';
    // Drawn slightly oversized so the blur does not fade to transparent at the edges.
    const margin = BACKDROP_SIZE * 0.12;
    context.drawImage(sampleCanvas, -margin, -margin, BACKDROP_SIZE + margin * 2, BACKDROP_SIZE + margin * 2);
    return { url: canvas.toDataURL('image/jpeg', JPEG_QUALITY), needsCssFilter: !canFilter };
  }

  /** Resolves once the browser has decoded the picture, so the fade never starts on a half-ready image. */
  function decodeImage(imageUrl) {
    const image = new Image();
    image.src = imageUrl;
    const decoded = image.decode ? image.decode() : Promise.resolve();
    const timeout = new Promise(function (resolve) { setTimeout(resolve, DECODE_TIMEOUT_MS); });
    return Promise.race([decoded, timeout]).catch(function () {});
  }

  /** Puts the picture on the hidden layer and cross-fades to it (one-off transition, not a loop). */
  function showBackdrop(backdropImageUrl, averageColor, needsCssFilter) {
    rootElement.classList.toggle('ambient--css-filter', needsCssFilter);
    visibleLayerIndex = 1 - visibleLayerIndex;
    const incomingLayer = layerElements[visibleLayerIndex];
    const outgoingLayer = layerElements[1 - visibleLayerIndex];

    incomingLayer.style.backgroundImage = 'url("' + backdropImageUrl + '")';
    incomingLayer.classList.add('is-visible');
    outgoingLayer.classList.remove('is-visible');

    rootElement.style.setProperty('--ambient-color', 'rgb(' + averageColor.r + ',' + averageColor.g + ',' + averageColor.b + ')');
    rootElement.classList.add('ambient--active');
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
      const backdrop = renderBackdrop(sample.canvas);
      await decodeImage(backdrop.url);
      if (requestId !== latestRequestId) {
        return;
      }
      showBackdrop(backdrop.url, averageColor, backdrop.needsCssFilter);
      setTextMode(chooseTextMode(averageColor));
    } catch (error) {
      if (requestId === latestRequestId) {
        reset();
      }
    }
  }

  /** Back to the default dark look (nothing playing, or the song has no album art). */
  function reset() {
    latestRequestId += 1;
    layerElements.forEach(function (layer) { layer.classList.remove('is-visible'); });
    rootElement.classList.remove('ambient--active');
    rootElement.style.removeProperty('--ambient-color');
    setTextMode('light');
  }

  app.ambientMode = { init, applyFromImageUrl, reset };
})(window.MusicPlayer = window.MusicPlayer || {});
