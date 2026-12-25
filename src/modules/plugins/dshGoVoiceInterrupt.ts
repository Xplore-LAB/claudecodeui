/** Detect a sustained onset locally. The browser provides echo cancellation and
 * noise suppression. No microphone samples leave this function. */
export async function watchDshGoVoiceInterrupt(
  signal: AbortSignal, playing: () => boolean, onSpeech: () => void,
): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
  });
  let context: AudioContext | undefined;
  let frame = 0;
  const cleanup = () => {
    cancelAnimationFrame(frame);
    for (const track of stream.getTracks()) track.stop();
    if (context) void context.close().catch(() => undefined);
    signal.removeEventListener('abort', cleanup);
  };
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', cleanup, { once: true });
    context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    await context.resume();
    signal.throwIfAborted();

    const samples = new Float32Array(analyser.fftSize);
    let onset: number | undefined;
    function sample(now: number) {
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (const amplitude of samples) energy += amplitude * amplitude;
      const rms = Math.sqrt(energy / samples.length);
      if (playing() && rms > 0.025) {
        onset ??= now;
        if (now - onset >= 160) {
          cleanup();
          onSpeech();
          return;
        }
      } else {
        onset = undefined;
      }
      frame = requestAnimationFrame(sample);
    }
    frame = requestAnimationFrame(sample);
  } catch (error) {
    cleanup();
    throw error;
  }
}
