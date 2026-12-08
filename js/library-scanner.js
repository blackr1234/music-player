/*
 * Reads a dropped (or picked) music folder and builds the library model.
 *
 *   Root folder
 *   ├── song.flac / song.mp3                  -> artist "(No artist)", album "(No album)"
 *   └── Artist            (1st level folder)
 *       ├── song.flac / song.mp3              -> album "(No album)"
 *       └── Album         (2nd level folder)
 *           ├── song.flac / song.mp3
 *           └── cover.jpg / cover.png   (album art; embedded art is never read)
 *
 * "(No artist)" is always listed after every other artist, and "(No album)" after every
 * other album of its artist.
 *
 * Library model:
 *   { artists, artistGroups: [{ label, artists }], albumCount, songCount }
 *   artist: { name, groupLabel, isNoArtist, albums }
 *   album:  { name, artistName, artist, isNoAlbum, songs, coverFile, coverUrl }
 *   song:   { id, path, title, fileName, file, mimeType, format, album }
 *     path: location relative to the root folder, e.g. "Artist/Album/01 - Song.mp3"
 *           (used to find the same song again after the folder is reloaded)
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

  const MAX_FOLDER_DEPTH = 2; // songs sit in the root, in [artist], or in [artist, album]

  const NO_ARTIST_NAME = '(No artist)';
  const NO_ALBUM_NAME = '(No album)';
  const NO_ARTIST_GROUP_LABEL = '?'; // its own rail group, always last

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

    // Keys start with a control character for the placeholders, so a real folder that happens
    // to be called "(No artist)" or "(No album)" is never merged with them.
    function getOrCreateAlbum(artistName, albumName, isNoArtist, isNoAlbum) {
      const key = (isNoArtist ? '\u0001' : '\u0002' + artistName) + '\u0000' + (isNoAlbum ? '\u0001' : '\u0002' + albumName);
      if (!albumsByKey.has(key)) {
        albumsByKey.set(key, {
          name: albumName,
          artistName: artistName,
          artist: null,
          isNoArtist: isNoArtist,
          isNoAlbum: isNoAlbum,
          songs: [],
          imageFiles: [],
          coverFile: null,
          coverUrl: null
        });
      }
      return albumsByKey.get(key);
    }

    /**
     * pathSegments are relative to the root folder:
     * [fileName], [artist, fileName] or [artist, album, fileName].
     */
    function addFile(pathSegments, file) {
      if (pathSegments.length < 1 || pathSegments.length > MAX_FOLDER_DEPTH + 1) {
        return;
      }
      const fileName = pathSegments[pathSegments.length - 1];
      if (isHiddenFile(fileName)) {
        return;
      }
      const folderNames = pathSegments.slice(0, -1);
      const isNoArtist = folderNames.length === 0;
      const isNoAlbum = folderNames.length < 2;
      const artistName = isNoArtist ? NO_ARTIST_NAME : folderNames[0];
      const albumName = isNoAlbum ? NO_ALBUM_NAME : folderNames[1];

      const album = getOrCreateAlbum(artistName, albumName, isNoArtist, isNoAlbum);
      if (isAudioFile(fileName)) {
        const extension = getExtension(fileName);
        songCount += 1;
        album.songs.push({
          id: 'song-' + songCount,
          path: pathSegments.join('/'),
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

    /** Alphabetical, except that the "(No ...)" placeholder always goes last. */
    function compareWithPlaceholderLast(first, second, isPlaceholder) {
      if (isPlaceholder(first) !== isPlaceholder(second)) {
        return isPlaceholder(first) ? 1 : -1;
      }
      return compareNames(first.name, second.name);
    }

    function build() {
      const artistsByKey = new Map();

      albumsByKey.forEach(function (album) {
        if (album.songs.length === 0) {
          return;
        }
        album.songs.sort(function (first, second) { return compareNames(first.title, second.title); });
        album.coverFile = pickCoverFile(album.imageFiles);

        const artistKey = album.isNoArtist ? '\u0001' : '\u0002' + album.artistName;
        if (!artistsByKey.has(artistKey)) {
          artistsByKey.set(artistKey, {
            name: album.artistName,
            isNoArtist: album.isNoArtist,
            groupLabel: album.isNoArtist ? NO_ARTIST_GROUP_LABEL : getInitialGroupLabel(album.artistName),
            albums: []
          });
        }
        const artist = artistsByKey.get(artistKey);
        album.artist = artist;
        artist.albums.push(album);
      });

      const artists = Array.from(artistsByKey.values());
      artists.sort(function (first, second) {
        return compareWithPlaceholderLast(first, second, function (artist) { return artist.isNoArtist; });
      });
      artists.forEach(function (artist) {
        artist.albums.sort(function (first, second) {
          return compareWithPlaceholderLast(first, second, function (album) { return album.isNoAlbum; });
        });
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
      .sort(function (firstLabel, secondLabel) {
        if ((firstLabel === NO_ARTIST_GROUP_LABEL) !== (secondLabel === NO_ARTIST_GROUP_LABEL)) {
          return firstLabel === NO_ARTIST_GROUP_LABEL ? 1 : -1; // "(No artist)" group goes below all
        }
        return compareGroupLabels(firstLabel, secondLabel);
      })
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
        if (folderSegments.length < MAX_FOLDER_DEPTH) { // never descend below artist/album
          await scanDirectoryHandle(childHandle, folderSegments.concat(childHandle.name), builder, onProgress);
        }
        return;
      }
      if (isRelevantFile(childHandle.name)) { // songs may sit in the root, an artist or an album folder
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
        if (folderSegments.length < MAX_FOLDER_DEPTH) { // never descend below artist/album
          await scanDirectory(childEntry, folderSegments.concat(childEntry.name), builder, onProgress);
        }
        return;
      }
      if (isRelevantFile(childEntry.name)) { // songs may sit in the root, an artist or an album folder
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
      const isAtSongDepth = segmentsBelowRoot.length >= 1 && segmentsBelowRoot.length <= MAX_FOLDER_DEPTH + 1; // file, artist/file or artist/album/file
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
