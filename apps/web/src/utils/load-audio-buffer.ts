import { isMediaSourceRef, readMediaSourceBlob, type MediaSourceInput } from "@openreel/core";

interface AudioLoadProgress {
  stage: "extracting" | "decoding";
  progress: number;
  message: string;
}

interface LoadAudioBufferOptions {
  audioTrackIndex?: number;
  onProgress?: (progress: AudioLoadProgress) => void;
}

export const loadAudioBuffer = async (
  audioContext: AudioContext | BaseAudioContext,
  source: MediaSourceInput,
  options: LoadAudioBufferOptions = {},
): Promise<AudioBuffer | null> => {
  const audioTrackIndex = options.audioTrackIndex ?? 0;

  // Object storage: stream the track as HTTP ranges without buffering the whole file.
  if (isMediaSourceRef(source)) {
    try {
      const { decodeAudioBufferStreaming } = await import("@openreel/core/media");
      options.onProgress?.({
        stage: "extracting",
        progress: 0.08,
        message: "Extracting audio track",
      });
      const streamed = await decodeAudioBufferStreaming(audioContext, source, audioTrackIndex, 6);
      if (streamed.status === "ok") {
        options.onProgress?.({
          stage: "decoding",
          progress: 1,
          message: "Audio ready for analysis",
        });
        return streamed.buffer;
      }
      if (streamed.status === "none") return null;
    } catch {
      // Fall through to the single in-memory download below.
    }
  }

  const blob: Blob = isMediaSourceRef(source)
    ? await readMediaSourceBlob(source)
    : source;

  try {
    const { extractAudioWav } = await import("@openreel/core/media");
    options.onProgress?.({
      stage: "extracting",
      progress: 0.08,
      message: "Extracting audio track",
    });
    const wavBlob = await extractAudioWav(blob, audioTrackIndex, {
      onProgress: (progress) => {
        options.onProgress?.({
          stage: "extracting",
          progress: Math.min(0.82, 0.08 + progress.progress * 0.72),
          message: "Extracting audio track",
        });
      },
    });
    options.onProgress?.({
      stage: "decoding",
      progress: 0.88,
      message: "Decoding extracted audio",
    });
    const arrayBuffer = await wavBlob.arrayBuffer();
    const decoded = await audioContext.decodeAudioData(arrayBuffer);
    options.onProgress?.({
      stage: "decoding",
      progress: 1,
      message: "Audio ready for analysis",
    });
    return decoded;
  } catch {
    options.onProgress?.({
      stage: "decoding",
      progress: 0.45,
      message: "Falling back to source audio decode",
    });
  }

  if (audioTrackIndex === 0) {
    try {
      options.onProgress?.({
        stage: "decoding",
        progress: 0.55,
        message: "Decoding source audio",
      });
      const arrayBuffer = await blob.arrayBuffer();
      const decoded = await audioContext.decodeAudioData(arrayBuffer);
      options.onProgress?.({
        stage: "decoding",
        progress: 1,
        message: "Audio ready for analysis",
      });
      return decoded;
    } catch {
      return null;
    }
  }

  return null;
};
