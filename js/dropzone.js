/*
 * Landing screen and drag overlay. Accepts a dropped folder anywhere on the page,
 * or a folder picked with the "Choose folder" button.
 *
 * Reports the chosen source to main.js through onFolderChosen:
 *   { type: 'folders', folders } from drag and drop
 *   { type: 'files',   files }    from the folder picker
 */
(function (app) {
  'use strict';

  const { formatCount } = app.textUtils;

  const COPY = {
    idle: {
      title: 'Drop your music folder here',
      subtitle: 'Drag the root folder of your collection onto this page. Nothing is uploaded: everything stays on your computer.'
    },
    dragging: {
      title: 'Release to load this folder',
      subtitle: ''
    },
    scanning: {
      title: 'Reading your collection…',
      subtitle: ''
    },
    error: {
      title: 'No music found',
      subtitle: ''
    }
  };

  const elements = {};
  let handleFolderChosen = function () {};
  let hasLibrary = false;
  let dragDepth = 0; // dragenter/dragleave also fire for child elements, so count them
  let state = 'idle';

  function init(options) {
    handleFolderChosen = options.onFolderChosen;
    elements.root = document.getElementById('dropzone');
    elements.title = document.getElementById('dropzone-title');
    elements.subtitle = document.getElementById('dropzone-subtitle');
    elements.folderInput = document.getElementById('folder-input');
    elements.closeButton = document.getElementById('dropzone-close');

    window.addEventListener('dragenter', handleDragEnter);
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('dragleave', handleDragLeave);
    window.addEventListener('drop', handleDrop);
    elements.folderInput.addEventListener('change', handleFolderPicked);
    elements.closeButton.addEventListener('click', hide);

    setState('idle');
    show();
  }

  // ---------- State and visibility ----------

  function setState(newState, subtitleOverride) {
    state = newState;
    elements.root.dataset.state = newState;
    elements.title.textContent = COPY[newState].title;
    elements.subtitle.textContent = subtitleOverride !== undefined ? subtitleOverride : COPY[newState].subtitle;
  }

  function show() {
    elements.root.classList.add('is-visible');
    elements.root.inert = false;
  }

  function hide() {
    elements.root.classList.remove('is-visible');
    elements.root.inert = true;
  }

  function markLibraryLoaded() {
    hasLibrary = true;
    elements.root.classList.add('is-closable');
  }

  function showScanning() {
    setState('scanning', 'Looking for songs…');
    show();
  }

  function updateScanProgress(songCount) {
    elements.subtitle.textContent = formatCount(songCount, 'song') + ' found so far';
  }

  function showError(message) {
    setState('error', message);
    show();
  }

  function showNothingFound() {
    showError('Expected a root folder containing artist folders, which contain album folders with .flac or .mp3 files inside. Try another folder.');
  }

  // ---------- Drag and drop ----------

  function containsFiles(event) {
    return Array.from((event.dataTransfer && event.dataTransfer.types) || []).includes('Files');
  }

  function handleDragEnter(event) {
    if (!containsFiles(event)) {
      return;
    }
    event.preventDefault();
    dragDepth += 1;
    if (state !== 'scanning') {
      setState('dragging');
      show();
    }
  }

  function handleDragOver(event) {
    if (containsFiles(event)) {
      event.preventDefault(); // required, otherwise the browser refuses the drop
      event.dataTransfer.dropEffect = 'copy';
    }
  }

  function handleDragLeave(event) {
    if (!containsFiles(event)) {
      return;
    }
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 && state === 'dragging') {
      setState('idle');
      if (hasLibrary) {
        hide();
      }
    }
  }

  function handleDrop(event) {
    if (!containsFiles(event)) {
      return;
    }
    event.preventDefault();
    dragDepth = 0;

    const folders = app.libraryScanner.getDroppedFolders(event.dataTransfer); // must be synchronous
    if (folders.length === 0) {
      showError('That was not a folder. Drag the whole collection folder, not individual files.');
      return;
    }
    handleFolderChosen({ type: 'folders', folders: folders });
  }

  // ---------- Folder picker ----------

  function handleFolderPicked() {
    const files = Array.from(elements.folderInput.files);
    elements.folderInput.value = ''; // allows picking the same folder again later
    if (files.length > 0) {
      handleFolderChosen({ type: 'files', files: files });
    }
  }

  app.dropzone = {
    init,
    hide,
    markLibraryLoaded,
    showScanning,
    updateScanProgress,
    showError,
    showNothingFound
  };
})(window.MusicPlayer = window.MusicPlayer || {});
