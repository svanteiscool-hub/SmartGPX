let soundsEnabled = true;
let stopArrivalSoundEnabled = true;

export function setAppSoundsEnabled(enabled: boolean): void {
  soundsEnabled = enabled;
}

export function areAppSoundsEnabled(): boolean {
  return soundsEnabled;
}

export function setStopArrivalSoundEnabled(enabled: boolean): void {
  stopArrivalSoundEnabled = enabled;
}

/** Play turn / wrong-turn alerts when navigation sounds are enabled. */
export function playAppSound(audio: HTMLAudioElement | null | undefined): void {
  if (!soundsEnabled || !audio) return;
  audio.currentTime = 0;
  void audio.play().catch(() => {
    /* blocked until user interacts — ignore */
  });
}

/** Play stop arrival (star) sound — controlled separately in Settings. */
export function playStopArrivalSound(
  audio: HTMLAudioElement | null | undefined,
): void {
  if (!stopArrivalSoundEnabled || !audio) return;
  audio.currentTime = 0;
  void audio.play().catch(() => {
    /* blocked until user interacts — ignore */
  });
}
