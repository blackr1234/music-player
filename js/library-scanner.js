/*
 * Reads a dropped (or picked) music folder and builds the library model.
 *
 *   Root folder
 *   └── Artist            (1st level folder)
 *       └── Album         (2nd level folder)
 *           ├── song.flac / song.mp3
 *           └── cover.jpg / cover.png   (album art; embedded art is never read)
 *
 * Library model:
 *   { artists, artistGroups: [{ label, artists }], albumCount, songCount }
 *   artist: { name, groupLabel, albums }
 *   album:  { name, artistName, artist, songs, coverFile, coverUrl }
 *   song:   { id, title, fileName, file, mimeType, format, album }
 */
(function (app) {
  'use strict';

  const { compareNames, getInitialGroupLabel, compareGroupLabels, createSongTitle } = app.textUtils;

  const AUDIO_MIME_TYPES = new Map([
    ['flac', 'audio/flac'],
    ['mp3', 'audio/mpeg']
  ]);
  const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png']);
  const PREFERRED_COVER_NAMES = ['cover', 'folder', 'front', 'album', 'albumart', 'artwork'];

  const FILE_FOLDER_DEPTH = 2; // a song sits inside [artist, album]

  // ---------- File type helpers ----------

  function getExtension(fileName) {
    const dotIndex = fileName.lastIndexOf('.');
    return dotIndex < 0 ? '' : fileName.slice(dotIndex + 1).toLowerCase();
  }

  function isHiddenFile(fileName) {
    return fileName.startsWith('.'); // e.g. macOS "._song.mp3" resource forks
  }

  function isAudioFile(fileName) {
    return AUDIO_MIME_TYPES.has(getExtension(fileName));
  }

  function isImageFile(fileName) {
    return IMAGE_EXTENSIONS.has(getExtension(fileName));
  }

  function isRelevantFile(fileName) {
    return !isHiddenFile(fileName) && (isAudioFile(fileName) || isImageFile(fileName));
  }

  // ---------- Library builder ----------

  function createLibraryBuilder() {
    const albumsByKey = new Map();
    let songCount = 0;

    function getOrCreateAlbum(artistName, albumName) {
      const key = artistName + '\u0000' + albumName;
      if (!albumsByKey.has(key)) {
        albumsByKey.set(key, {
          name: albumName,
          artistName: artistName,
          artist: null,
          songs: [],
          imageFiles: [],
          coverFile: null,
          coverUrl: null
        });
      }
      return albumsByKey.get(key);
    }

    /** pathSegments are relative to the root folder: [artist, album, fileName]. */
    function addFile(pathSegments, file) {
      if (pathSegments.length !== 3) {
        return;
      }
      const artistName = pathSegments[0];
      const albumName = pathSegments[1];
      const fileName = pathSegments[2];
      if (isHiddenFile(fileName)) {
        return;
      }

      const album = getOrCreateAlbum(artistName, albumName);
      if (isAudioFile(fileName)) {
        const extension = getExtension(fileName);
        songCount += 1;
        album.songs.push({
          id: 'song-' + songCount,
          title: createSongTitle(fileName),
          fileName: fileName,
          file: file,
          mimeType: AUDIO_MIME_TYPES.get(extension),
          format: extension.toUpperCase(),
          album: album
        });
      } else if (isImageFile(fileName)) {
        album.imageFiles.push({ name: fileName, file: file });
      }
    }

    function build() {
      const artistsByName = new Map();

      albumsByKey.forEach(function (album) {
        if (album.songs.length === 0) {
          return;
        }
        album.songs.sort(function (first, second) { return compareNames(first.title, second.title); });
        album.coverFile = pickCoverFile(album.imageFiles);

        if (!artistsByName.has(album.artistName)) {
          artistsByName.set(album.artistName, {
            name: album.artistName,
            groupLabel: getInitialGroupLabel(album.artistName),
            albums: []
          });
        }
        const artist = artistsByName.get(album.artistName);
        album.artist = artist;
        artist.albums.push(album);
      });

      const artists = Array.from(artistsByName.values());
      artists.sort(function (first, second) { return compareNames(first.name, second.name); });
      artists.forEach(function (artist) {
        artist.albums.sort(function (first, second) { return compareNames(first.name, second.name); });
      });

      return {
        artists: artists,
        artistGroups: groupArtistsByInitial(artists),
        albumCount: artists.reduce(function (total, artist) { return total + artist.albums.length; }, 0),
        songCount: songCount
      };
    }

    return {
      addFile: addFile,
      getSongCount: function () { return songCount; },
      build: build
    };
  }

  /** Prefers cover/folder/front.. by name, otherwise the first image alphabetically. */
  function pickCoverFile(imageFiles) {
    if (imageFiles.length === 0) {
      return null;
    }
    const sortedImages = imageFiles.slice().sort(function (first, second) {
      return compareNames(first.name, second.name);
    });
    for (const preferredName of PREFERRED_COVER_NAMES) {
      const match = sortedImages.find(function (image) {
        return image.name.replace(/\.[^.]+$/, '').toLowerCase() === preferredName;
      });
      if (match) {
        return match.file;
      }
    }
    return sortedImages[0].file;
  }

  function groupArtistsByInitial(artists) {
    const artistsByLabel = new Map();
    artists.forEach(function (artist) {
      if (!artistsByLabel.has(artist.groupLabel)) {
        artistsByLabel.set(artist.groupLabel, []);
      }
      artistsByLabel.get(artist.groupLabel).push(artist);
    });
    return Array.from(artistsByLabel.keys())
      .sort(compareGroupLabels)
      .map(function (label) { return { label: label, artists: artistsByLabel.get(label) }; });
  }

  // ---------- Source 1: drag and drop ----------
  //
  // Two APIs can read a dropped folder:
  //  - File System Access handles (Chrome/Edge). Used first because Chrome's older entry API
  //    fails with "EncodingError" when the page is opened from file://.
  //  - FileSystemEntry (Firefox/Safari, and Chrome from http://). Used as the fallback.

  /**
   * Must be called synchronously inside the "drop" event handler:
   * the DataTransfer items become unreadable once the handler returns.
   * Returns [{ entry, handlePromise }] for every dropped folder.
   */
  function getDroppedFolders(dataTransfer) {
    const folders = [];
    for (const item of Array.from(dataTransfer.items || [])) {
      if (item.kind !== 'file') {
        continue;
      }
      const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
      if (!entry || !entry.isDirectory) {
        continue;
      }
      const handlePromise = item.getAsFileSystemHandle
        ? item.getAsFileSystemHandle().catch(function () { return null; })
        : Promise.resolve(null);
      folders.push({ entry: entry, handlePromise: handlePromise });
    }
    return folders;
  }

  async function scanDroppedFolders(folders, onProgress) {
    const builder = createLibraryBuilder();
    for (const folder of folders) {
      const handle = await folder.handlePromise;
      let wasScanned = false;
      if (handle && handle.kind === 'directory') {
        try {
          await scanDirectoryHandle(handle, [], builder, onProgress);
          wasScanned = true;
        } catch (error) {
          console.warn('File System Access scan failed, trying the entry API', error);
        }
      }
      if (!wasScanned) {
        await scanDirectory(folder.entry, [], builder, onProgress);
      }
    }
    return builder.build();
  }

  // --- File System Access API ---

  async function scanDirectoryHandle(directoryHandle, folderSegments, builder, onProgress) {
    const children = [];
    for await (const childHandle of directoryHandle.values()) {
      children.push(childHandle);
    }

    await Promise.all(children.map(async function (childHandle) {
      if (childHandle.kind === 'directory') {
        if (folderSegments.length < FILE_FOLDER_DEPTH) { // never descend below artist/album
          await scanDirectoryHandle(childHandle, folderSegments.concat(childHandle.name), builder, onProgress);
        }
        return;
      }
      if (folderSegments.length === FILE_FOLDER_DEPTH && isRelevantFile(childHandle.name)) {
        const file = await childHandle.getFile();
        builder.addFile(folderSegments.concat(childHandle.name), file);
        onProgress(builder.getSongCount());
      }
    }));
  }

  // --- FileSystemEntry API ---

  function readAllDirectoryEntries(directoryEntry) {
    const reader = directoryEntry.createReader();
    const allEntries = [];

    function readNextBatch() {
      return new Promise(function (resolve, reject) {
        reader.readEntries(resolve, reject); // returns at most ~100 entries per call
      }).then(function (batch) {
        if (batch.length === 0) {
          return allEntries;
        }
        allEntries.push.apply(allEntries, batch);
        return readNextBatch();
      });
    }
    return readNextBatch();
  }

  function getFileFromEntry(fileEntry) {
    return new Promise(function (resolve, reject) {
      fileEntry.file(resolve, reject);
    });
  }

  /** folderSegments: names of the folders below the root that lead to directoryEntry. */
  async function scanDirectory(directoryEntry, folderSegments, builder, onProgress) {
    const childEntries = await readAllDirectoryEntries(directoryEntry);

    await Promise.all(childEntries.map(async function (childEntry) {
      if (childEntry.isDirectory) {
        if (folderSegments.length < FILE_FOLDER_DEPTH) { // never descend below artist/album
          await scanDirectory(childEntry, folderSegments.concat(childEntry.name), builder, onProgress);
        }
        return;
      }
      if (folderSegments.length === FILE_FOLDER_DEPTH && isRelevantFile(childEntry.name)) {
        const file = await getFileFromEntry(childEntry);
        builder.addFile(folderSegments.concat(childEntry.name), file);
        onProgress(builder.getSongCount());
      }
    }));
  }

  // ---------- Source 2: <input type="file" webkitdirectory> ----------

  async function scanSelectedFiles(files, onProgress) {
    const builder = createLibraryBuilder();
    files.forEach(function (file) {
      const relativePath = file.webkitRelativePath || '';
      const segmentsBelowRoot = relativePath.split('/').slice(1); // first segment is the root folder
      const isAtSongDepth = segmentsBelowRoot.length === FILE_FOLDER_DEPTH + 1; // artist/album/file
      if (isAtSongDepth && isRelevantFile(file.name)) {
        builder.addFile(segmentsBelowRoot, file);
        onProgress(builder.getSongCount());
      }
    });
    return builder.build();
  }

  app.libraryScanner = {
    getDroppedFolders,
    scanDroppedFolders,
    scanSelectedFiles
  };
})(window.MusicPlayer = window.MusicPlayer || {});
