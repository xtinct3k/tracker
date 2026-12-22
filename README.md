# PitchIQ

A local web app for reviewing FC Clubs gameplay from YouTube or uploaded video files. The server listens on the loopback interface. This workspace already has dependencies and a built frontend.

## Run

From the project folder, run `npm start` and open <http://127.0.0.1:5173>. Use `npm run dev` while editing or `npm run build` to refresh the production frontend. Run one server at a time. Set PORT to change the port.

For a fresh installation on macOS or Linux, install Node.js 22.12 or newer, Python 3.12–3.14, and FFmpeg with ffprobe and libx264 available on PATH. Then run

```sh
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm run build
npm start
```

## Review a match

1. On the analysis screen, paste a YouTube video link you have permission to process or select **Upload video** and choose a local file. You can also drop a video onto the upload area. MP4, MOV, MKV, WebM and AVI are supported with compatible FFmpeg codecs. Public videos with accessible H.264 streams work best.
2. Enter **Start time** and **End time** to select a clip. For example, use `01:00` and `02:00` to analyse the second minute. Select **Full video** to clear both fields. Times are video timestamps in MM:SS or HH:MM:SS. New analyses start with **Full video** selected. A YouTube timestamp is ignored. The saved APX review remains a separate 01:00–02:00 clip in the library.
3. Choose an analysis method. Leave the server running through download and analysis. Long matches can take considerable time and disk space. The library stores the selected video and event data locally in `private/matches`.
4. Select an event to play from that moment. Choose an event type in the breakdown to filter the feed and timeline. Use the pencil to correct a tag or **Add event** at the current video time.
5. Use the status menu beside the title to compare the current review with the original detections. Export saves all events from the selected version as CSV or JSON. Each exported timestamp is relative to the original video. Local scans include a sampled frame count in the JSON export.

## Analysis methods

- **Local detection** uses OpenCV at eight frames per second. Analysis runs from start to finish in overlapping windows so memory use stays manageable on long videos. It links small bright ball candidates over time, infers possession from nearby light and dark shirts, and proposes carries, passes and changes of possession. A stable digit change in the standard top-left Clubs scoreboard suggests a goal. The last nearby pass before the score change may be flagged as a possible assist. Check both in the footage. There is no automatic player identification in local mode. Different overlays, camera cuts, similar kits, celebrations, occlusions and fast passes can cause errors.
- **Gemini** is optional. It sends silent video chunks to Google using the key entered for that run. The key is not written to the library. API charges and quota limits may apply. The model defaults to gemini-helium and can be changed with GEMINI_MODEL. See [video inputs](https://ai.google.dev/gemini-api/docs/video-understanding) and [structured output](https://ai.google.dev/gemini-api/docs/structured-output). This mode has not been tested with a live key.
- **Manual tagging** imports the video with an empty event list.

The reviewed APX sample combines frame inspection and local analysis. It includes pass attempts and a challenged dribble, with approximate player labels where visible. Counts describe tags, not official game statistics. No other portion of this video was analysed during testing.

## Checks

`npm test` runs the React component tests in jsdom and the Python scoreboard tests. The latter use synthetic scoreboard changes. The included real sample has no scoring event. YouTube import requires internet access. If extraction stops working after changes on YouTube, update yt-dlp with `.venv/bin/python -m pip install -U 'yt-dlp[default]'`.

## Detection and calibration preview

Open a match in **Library** and select **Detection & calibration**. The [saved APX preview](http://127.0.0.1:5173/?preview=apx) covers only 01:00–02:00. Use the minute arrows or seek in the video and choose **Scan current minute**. Scanning starts at the minute boundary relative to the imported video or clip. One local worker runs at a time. Completed windows are cached next to the match and removed when it is deleted.

The local preview samples five frames per second. Click a player box or map marker to highlight the track and its previous six seconds. The player position uses the bottom centre of the box. The map shows visible detections on an estimated 105 × 68 m surface. Select **Export tracking data** to save the current window as JSON. Frame i occurs at videoStart + i/fps seconds. Each box is [left, top, width, height] in the 1280 × 720 viewport. xy is measured in metres from the top left of the tactical map. H projects pitch coordinates onto video pixels. Interpolated display positions are excluded from exports.

The three pretrained checkpoints come from the [Roboflow Sports soccer example](https://github.com/roboflow/sports/tree/main/examples/soccer). Calibration compares the learned pitch mapping against painted lines and fits a separate geometric model for the wide, level FC camera. Estimated lines may differ from the actual markings. Unsupported alignment leaves the map blank. The local tracker associates detections by kit shade, position and estimated velocity. Player IDs can change at cuts, overlaps, re-entry or minute boundaries. They are temporary and do not identify player names or hair colours. The ball detector can miss the ball and mistake other markers for it. Event totals are independent of this preview.

### Preview setup on a new machine

The current workspace already has these files. For a fresh installation, use Python 3.12 and FFmpeg, then install the preview dependencies and download the checkpoints from the [upstream setup script](https://github.com/roboflow/sports/blob/main/examples/soccer/setup.sh).

```sh
python3.12 -m venv .vision
.vision/bin/python -m pip install -r requirements-vision.txt
mkdir -p models
.vision/bin/gdown 17PXFNlx-jI7VjVo_vQnB1sONjRyvoB-q -O models/player.pt
.vision/bin/gdown 1Ma5Kt86tgpdjCTKfum79YMgNnSjcoOyf -O models/pitch.pt
.vision/bin/gdown 1isw4wx-MK9h9LMr36VvIWlJD6ppUvw7V -O models/ball.pt
.vision/bin/python -m unittest test_vision
```

The preview uses Apple MPS, CUDA or CPU in that order. No Gemini key is needed. Weights are stored under models/ and excluded from version control.

## Player heatmaps

Open **Library → match → Player heatmaps** or the [APX black team](http://127.0.0.1:5173/?preview=apx&view=heatmaps). Use the minute arrows for a different window. **Scan full video** processes every minute of the imported range in sequence. Keep the heatmap tab open until the scan completes. Completed minutes are cached. Reopen the full scan to combine them again.

- Red marks the most frequently occupied areas for each player. Each mapped sample adds one fifth of a second. The density uses a Gaussian kernel with a 2.5 m standard deviation. Unmapped and off-camera positions are left out. A short cameo can look as bright as a long appearance, so check the seconds mapped.
- Coloured overhead triangles associate players within a kit across short tracks and minutes. This assumes stable, unique marker colours per team throughout the recording. Cuts, overlaps, shared colours and changes of player can cause errors. Unconfirmed track numbers stay separate by minute. Tracks are independent of event tags.
- When Tesseract is installed on PATH, the local reader checks the standard top-right HUD every three seconds and uses repeated text and a consistent gold badge to suggest the controlled player's name. Install Tesseract with `brew install tesseract` on macOS. Other players' overhead name crops are shown where detected. Use the pencil to review a crop and save a name for this match. Use the video timestamp to inspect the highlighted track.
- The APX example includes eight manually transcribed overhead tags, an automatic HUD name and two unnamed markers. Its cyan and violet keeper teams were reviewed manually. New recordings show keepers separately. Only positions near either goal end are counted for keepers. The white team in this sample lacks distinct colours and is split into tracks.
- Download a player's PNG with the arrow on their card. **Save maps** exports a single sheet for groups of up to 12. All detection and rendering runs locally without a Gemini key.
