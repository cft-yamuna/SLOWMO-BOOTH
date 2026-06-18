# Quick capture-card fps test.
# Records 5s from the configured card, then reports the REAL measured fps
# (frames / duration), not the misleading stream tag.

$ErrorActionPreference = "Stop"
$out = "tmp\fps-test.mp4"

Write-Host 'Recording 5s from "USB Video"... wave your hand for motion.'
ffmpeg -hide_banner -loglevel error -y `
  -f dshow -vcodec mjpeg -framerate 60 -video_size 1920x1080 -rtbufsize 256M `
  -i video="USB Video" -t 5 -c:v copy $out

$dur = [double](ffprobe -v error -select_streams v:0 -show_entries format=duration -of csv=p=0 $out)
$cnt = [int](ffprobe -v error -select_streams v:0 -count_frames -show_entries stream=nb_read_frames -of csv=p=0 $out)
$tag = (ffprobe -v error -select_streams v:0 -show_entries stream=r_frame_rate -of csv=p=0 $out)

$fps = [math]::Round($cnt / $dur, 1)
Write-Host ""
Write-Host "  requested/tagged: $tag"
Write-Host "  REAL measured  : $cnt frames / $([math]::Round($dur,2))s = $fps fps"
