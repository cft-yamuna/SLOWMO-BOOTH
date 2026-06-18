#!/usr/bin/env bash
# Quick capture-card fps test. Records 5s from the configured card, then reports
# the REAL measured fps (frames / duration), not the misleading stream tag.
set -e

FFMPEG="/c/Users/iamne/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-8.1.1-full_build/bin/ffmpeg.exe"
FFPROBE="/c/Users/iamne/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-8.1.1-full_build/bin/ffprobe.exe"
OUT="tmp/fps-test.mp4"

echo "Recording 5s from \"USB Video\"... wave your hand for motion."
"$FFMPEG" -hide_banner -loglevel error -y \
  -f dshow -vcodec mjpeg -framerate 60 -video_size 1920x1080 -rtbufsize 256M \
  -i video="USB Video" -t 5 -c:v copy "$OUT"

DUR=$("$FFPROBE" -v error -select_streams v:0 -show_entries format=duration -of csv=p=0 "$OUT")
CNT=$("$FFPROBE" -v error -select_streams v:0 -count_frames -show_entries stream=nb_read_frames -of csv=p=0 "$OUT")
TAG=$("$FFPROBE" -v error -select_streams v:0 -show_entries stream=r_frame_rate -of csv=p=0 "$OUT")
awk -v c="$CNT" -v d="$DUR" -v t="$TAG" 'BEGIN{printf "\n  requested/tagged: %s\n  REAL measured  : %d frames / %.2fs = %.1f fps\n", t, c, d, c/d}'
