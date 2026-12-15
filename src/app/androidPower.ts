/** Hold a screen lock only until playback stops or the app is hidden. */
export function keepAndroidPlaybackScreenOn(doc: Document, wakeLock: WakeLock | undefined, native?: { setVideoActive(active: boolean): void }): () => void {
  if (native) {
    const update = () => native.setVideoActive(!doc.hidden)
    doc.addEventListener('visibilitychange', update)
    update()
    return () => {
      doc.removeEventListener('visibilitychange', update)
      native.setVideoActive(false)
    }
  }
  if (!wakeLock) return () => {}
  let held: WakeLockSentinel | null = null
  let active = true
  let revision = 0
  const release = () => {
    revision++
    const previous = held
    held = null
    void previous?.release().catch(() => {})
  }
  const update = () => {
    if (doc.hidden) { release(); return }
    if (held && !held.released) return
    const generation = ++revision
    void wakeLock.request('screen').then(lock => {
      if (!active || doc.hidden || generation !== revision) return lock.release()
      held = lock
    }).catch(() => {})
  }
  doc.addEventListener('visibilitychange', update)
  update()
  return () => {
    active = false
    doc.removeEventListener('visibilitychange', update)
    release()
  }
}

/** Preserve playback intent while parking the foreground-heavy work in power saver. */
export function watchAndroidPlaybackVisibility(doc: Document, powerSaver: () => boolean, park: () => void, resume: () => void): () => void {
  let parked = false
  const update = () => {
    if (doc.hidden && !parked && powerSaver()) {
      parked = true
      park()
    } else if (!doc.hidden && parked) {
      parked = false
      resume()
    }
  }
  doc.addEventListener('visibilitychange', update)
  update()
  return () => doc.removeEventListener('visibilitychange', update)
}

/** A pending seek can finish after backgrounding and try to resume its element. */
export function holdAndroidVideosPaused(videos: readonly HTMLMediaElement[]): () => void {
  const pause = (event: Event) => { (event.currentTarget as HTMLMediaElement).pause() }
  for (const video of videos) {
    video.addEventListener('play', pause)
    video.pause()
  }
  return () => { for (const video of videos) video.removeEventListener('play', pause) }
}
