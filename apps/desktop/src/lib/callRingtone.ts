/** Local generated ringtone, no network, microphone or downloaded recording. */
export function startCallRingtone(): () => void {
  if (typeof AudioContext === "undefined") return () => {};
  const ctx = new AudioContext();
  let stopped = false;
  const beep = () => {
    if (stopped || ctx.state === "closed") return;
    const oscillator = ctx.createOscillator(), gain = ctx.createGain();
    oscillator.frequency.value = 440; gain.gain.value = 0.06;
    oscillator.connect(gain); gain.connect(ctx.destination);
    oscillator.start(); oscillator.stop(ctx.currentTime + 0.4);
  };
  void ctx.resume().then(beep).catch(() => {});
  const timer = setInterval(beep, 2000);
  return () => { stopped = true; clearInterval(timer); void ctx.close().catch(() => {}); };
}
