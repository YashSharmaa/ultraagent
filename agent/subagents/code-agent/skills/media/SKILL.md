---
description: "Use for audio or video: get a long recording ready to transcribe, cut a clip, compress a video to send, pull the sound out, take still frames, make a GIF, burn in captions, reframe to 9:16, fix loudness or noise, or make a photo slideshow."
---

# Audio and video

FFmpeg here is an LGPL build: H.264 is encoded with OpenH264 (`libopenh264`), AAC with FFmpeg's own `aac`, MP3 with `libmp3lame`; there is no x264 or x265. `sandbox-media` does the common jobs and prints JSON; plain `ffmpeg` and `ffprobe` are there for the rest.

## What is in it

`sandbox-media probe in.mp4` gives the length, size and streams. Then `sandbox-media frames in.mp4 --out /tmp/frames --every 10` gives a still every 10 seconds (at most 30) to open with `read_file` and look at.

## A long recording to transcribe

A transcript, a summary, action items at their [mm:ss] and .srt or .vtt captions of a recording they sent are not a code job: the chat's own `transcribe_audio` makes them, up to 3 hours at once, with speakers. Say so in your reply rather than doing it here.

There is no speech model on this machine. Only when a job of yours needs the sound in pieces, cut it into pieces the speech port takes, and say in your reply that the pieces are ready for it, with the manifest:

```bash
sandbox-media chunk call.m4a --out /workspace/out/call-pieces          # 10-minute pieces at most
```

Each piece is mono 16 kHz MP3 that ends in a pause where one is near, and `manifest.json` gives each piece's start and end in the original, so the transcripts can be joined in order with their times. An hour makes six or seven pieces of about 3.5 MB.

## Cut and compress

```bash
sandbox-media cut in.mp4 clip.mp4 --start 00:01:10 --end 00:01:20             # instant, starts at the key frame before
sandbox-media cut in.mp4 clip.mp4 --start 00:01:10 --end 00:01:20 --exact     # re-encoded, frame-exact
sandbox-media compress in.mp4 small.mp4 --target-mb 15 --max-height 720       # plays inline on a phone
```

Check the result with `probe` (length and size) and a frame or two before handing it back. Anything longer than about 30 seconds of work runs as a detached job.

## Make a GIF, a vertical cut, captions, a slideshow

Each of these burns a small label into the corner ("Made with AI" on what we make, "Edited with AI" on their own footage) and puts it in the file's comment. Never take it out or cover it, and put the result's `caption` under the file when you hand it back.

```bash
sandbox-media gif clip.mp4 out/clip.gif --start 3 --seconds 6          # at most 10 s, 480 px, 15 MB
sandbox-media gif a.jpg b.jpg c.jpg out/photos.gif --each 0.8          # photos in turn
sandbox-media animation a.jpg b.jpg out/loop.mp4                       # silent MP4: plays like a GIF, up to 50 MB
sandbox-media srt-burn talk.mp4 talk.srt out/captioned.mp4             # .srt or .vtt
sandbox-media reframe wide.mp4 out/vertical.mp4 --mode blur            # 1080x1920; --mode crop fills it
sandbox-media loudnorm voice.m4a out/level.m4a                         # two passes, to -16 LUFS
sandbox-media denoise voice.m4a out/clean.m4a --strength 12            # steady hum and hiss down
sandbox-media slideshow 1.jpg 2.jpg 3.jpg out/show.mp4 --voice narration.mp3 --captions narration.srt
```

A slideshow is at most 60 s and 30 photos, each slowly zooming; with a voice, it runs as long as the voice, and with `--music` the music sits under it. The captions come from a timed transcript of the voice (the chat's `transcribe_audio` makes the .srt). Their own footage is edited up to 10 minutes. Look at two or three frames before handing a video back.

Never make anyone appear to say or do something they did not: no face or lip animation of a real person, and no cloned voice. A person's own photo may appear as it is.
