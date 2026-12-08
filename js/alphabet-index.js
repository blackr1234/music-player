/*
 * Vertical A-Z rail on the left edge of the page.
 * - click / tap a letter, or press and drag along the rail, to jump to that artist group
 * - scroll the mouse wheel over the rail to step through the available letters
 */
(function (app) {
  'use strict';

  const { createElement } = app.dom;

  const WHEEL_DELTA_PER_STEP = 40;
  const MAX_RAIL_LABELS = 30;

  let railElement = null;
  let letterButtons = [];
  let allLabels = [];       // every group label of the library, in order
  let availableLabels = []; // the labels actually shown on the rail (at most MAX_RAIL_LABELS)
  let activeLabel = null;
  let wheelDeltaAccumulator = 0;
  let isScrubbing = false;
  let handleLetterChosen = function () {};

  function init(options) {
    handleLetterChosen = options.onLetterChosen;
    railElement = document.getElementById('alphabet-index');

    railElement.addEventListener('pointerdown', handlePointerDown);
    railElement.addEventListener('pointermove', handlePointerMove);
    railElement.addEventListener('pointerup', handlePointerEnd);
    railElement.addEventListener('pointercancel', handlePointerEnd);
    railElement.addEventListener('click', handleKeyboardClick);
    railElement.addEventListener('wheel', handleWheel, { passive: false });
  }

  /**
   * labelsWithArtists: the group labels that exist in the library, already in display order,
   * e.g. ["#", "A", "B", "周", "?"]. Only these are shown; there are no empty A-Z slots.
   */
  function render(labelsWithArtists) {
    allLabels = labelsWithArtists;
    availableLabels = pickEvenly(labelsWithArtists, MAX_RAIL_LABELS);
    activeLabel = null;
    letterButtons = availableLabels.map(createLetterButton);
    railElement.replaceChildren.apply(railElement, letterButtons);
  }

  /** Keeps `limit` items spread evenly over the list, always including the first and the last. */
  function pickEvenly(labels, limit) {
    if (labels.length <= limit) {
      return labels;
    }
    const picked = [];
    for (let slot = 0; slot < limit; slot++) {
      picked.push(labels[Math.round(slot * (labels.length - 1) / (limit - 1))]);
    }
    return picked;
  }

  /** A group without its own rail letter is shown as the nearest letter before it. */
  function getRailLabelFor(label) {
    const groupIndex = allLabels.indexOf(label);
    let railLabel = availableLabels[0];
    availableLabels.forEach(function (candidate) {
      if (allLabels.indexOf(candidate) <= groupIndex) {
        railLabel = candidate;
      }
    });
    return railLabel;
  }

  function createLetterButton(label) {
    const button = createElement('button', 'alphabet-index__letter', label);
    button.type = 'button';
    button.dataset.label = label;
    button.setAttribute('aria-label', 'Jump to artists starting with ' + label);
    return button;
  }

  function setActiveLabel(label) {
    label = getRailLabelFor(label);
    if (label === activeLabel) {
      return;
    }
    activeLabel = label;
    letterButtons.forEach(function (button) {
      button.classList.toggle('is-active', button.dataset.label === label);
    });
  }

  function chooseLabel(label, scrollBehavior) {
    setActiveLabel(label);
    handleLetterChosen(label, scrollBehavior);
  }

  // ---------- Pointer: click and drag ----------

  /** Closest enabled letter to the pointer, so the whole rail height is a usable target. */
  function findNearestAvailableLabel(clientY) {
    let nearestLabel = null;
    let nearestDistance = Infinity;
    letterButtons.forEach(function (button) {
      if (button.disabled) {
        return;
      }
      const rectangle = button.getBoundingClientRect();
      const distance = Math.abs(rectangle.top + rectangle.height / 2 - clientY);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestLabel = button.dataset.label;
      }
    });
    return nearestLabel;
  }

  function handlePointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    isScrubbing = true;
    railElement.setPointerCapture(event.pointerId);
    const label = findNearestAvailableLabel(event.clientY);
    if (label) {
      chooseLabel(label, 'smooth');
    }
  }

  function handlePointerMove(event) {
    if (!isScrubbing) {
      return;
    }
    const label = findNearestAvailableLabel(event.clientY);
    if (label && label !== activeLabel) {
      chooseLabel(label, 'auto'); // instant while dragging, smooth scrolling would lag behind
    }
  }

  function handlePointerEnd() {
    isScrubbing = false;
  }

  /** Enter/Space on a focused letter (detail === 0 means the click came from the keyboard). */
  function handleKeyboardClick(event) {
    const button = event.target.closest('.alphabet-index__letter');
    if (button && event.detail === 0) {
      chooseLabel(button.dataset.label, 'smooth');
    }
  }

  // ---------- Mouse wheel ----------

  function handleWheel(event) {
    event.preventDefault();
    wheelDeltaAccumulator += event.deltaY;
    if (Math.abs(wheelDeltaAccumulator) < WHEEL_DELTA_PER_STEP) {
      return;
    }
    const step = Math.sign(wheelDeltaAccumulator);
    wheelDeltaAccumulator = 0;

    const currentIndex = availableLabels.indexOf(activeLabel);
    const nextIndex = Math.min(Math.max(currentIndex + step, 0), availableLabels.length - 1);
    if (availableLabels[nextIndex] !== undefined) {
      chooseLabel(availableLabels[nextIndex], 'auto');
    }
  }

  app.alphabetIndex = { init, render, setActiveLabel };
})(window.MusicPlayer = window.MusicPlayer || {});
