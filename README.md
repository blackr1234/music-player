# Objective

Write a music player website that allows users to drag and drop a local folder full of folders of music files, specifically FLAC and MP3, and optional album art JPG and PNG files.

---

# Requirements

## Overview

1. The website should have modern user friendly and efficient user interface and fancy transition effects.
2. User will drag and drop a music collection folder into the website, and the website will load the files without reading metadata.
3. Input directory structure
    1. Root directory: All folders under the root directory are artists.
    2. Artist directory: All folders under an artist directory are albums.
    3. Album directory: There are only files in an album, multiple song files and an optional JPG or PNG album art file.
4. Shuffle feature with on/off toggle. Shuffle behaviors depend on the repeat option.
5. Repeat feature with 5 toggle mode options:
    1. All: Repeat all songs.
    2. Artist: Repeat all songs of the same artist of the currently opened song.
    3. Album: Repeat all songs of the same album of the currently opened song.
    4. Song: Repeat only the currently opened song.
    5. Turned off.
6. Do NOT use any 3rd party libraries.

---

## Layout

1. There are 3 panels.
2. Left panel: An always visible artist list. Clicking on an artist name opens up the center panel and displays the artist's albums and songs. The currently opened artist will be in a selected state.
3. Center panel: Song list of an opened artist grouped by album. Clicking on a song opens up the right panel and plays the song. The currently opened song will be in a selected state.
4. Right panel: The playing song.
5. Panel widths:
    - When only the left panel is present, it takes 50% of the website's width.
    - When left and center panels are opened, left panel takes 35% and center panel takes 65% of the website's width.
    - When all 3 panels are opened, left panel takes 25%, center panel takes 45%, and right panel takes 30%.
6. The website will display the album art JPG or PNG present in the same folder of the song file when the song is displayed in a list or being played. Only read the album art file next to the song files. Do NOT read album art from the music file itself (embedded album art).
7. When a song is being played, apply YouTube ambient mode style to the entire website that uses the album art plus some blur effects, so the website looks cool. All text on the website should remain visible, toggle between white and black text on the entire website to contrast the main color of the ambient mode. The ambient mode will be implemented with a background image which is static, and do NOT animate the ambient mode so the website won't be power-hungry.
8. Use virtual lists to improve performance on the artist list and album list.
9. Mouse wheel scrolling can control audio volume and the playback progress.
10. Only Artist name and album names displayed in the center panel as well as song name, artist name and album name in the right panel can be highlighted/selected. All other text cannot be highlighted/selected.

### Left panel

1. The artist list is ordered alphabetically and grouped by the 1st characters of their names.
2. The album art of the artist's 1st album will be displayed to the left of the artist name.
3. An index list UI element is on the left side of the page that allows clicking or scrolling on a 1st letter of an artist name to quickly scroll to the artists whose names start with such character.
4. The list is a virtual list that improves website performance.
5. A search box at the top of the left panel supports fuzzy search (typo-tolerant) with artist name, album name and song name. Single-clicking on an artist name will display a list of album in the center panel.

---

### Center panel

1. The center panel is a list of songs grouped by album.
2. Albums are ordered alphabetically.
3. Songs are ordered alphabetically under their album.
4. Single-click a song will play the song.
5. The list is a virtual list that improves website performance.

---

### Right panel

1. Shows the song currently playing/paused.
2. It shows these user-selectable labels:
    1. Song name.
    2. Artist name. A top-right point arrow icon button next to it, when clicked, selects the artist (same as clicking on an artist name in left panel).
    3. Album name. A top-right point arrow icon button next to it, when clicked, selects the artist and scrolls to the album in the center panel.
    4. followed by a playback progress bar scrollable by mouse wheel.
3. Below the playback progress bar, there are several big and accessible music controls:
    1. Shuffle toggle button.
    2. Previous song button
    3. Play/pause button in a circle button filled with white background.
    4. Next song button.
    5. Repeat toggle button.
    6. Audio volume progress bar scrollable by mouse wheel.
4. Next to the audio volume control, an equalizer icon button will bring up an overlay equalizer configuration panel.

---

### Equalizer panel

2. When displayed, the current user interface will be blurred and disabled, and it will be shown as an overlay panel.
3. It shows 10 adjustable vertical EQ bars for adjusting up to +/- 20 dB for different Hz values (a range commonly found in popular music players).
4. The EQ data is stored in and read from LocalStorage.
5. EQ will affect frequency bands when playing songs.

---

## Coding style

1. Use separate CSS, JS, SVG files for different functions instead of having everything in just a single HTML file.
2. Use meaning JavaScript function names. Code must be easy to read and maintain.
