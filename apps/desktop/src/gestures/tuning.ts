import { AI, features, saveModel, setActiveModel, trainModel, type HandLabel, type Sample, type Scores } from './classifier';
import type { Point, Size } from './shared';

export const TUNING = { POSE_MS: 4000, READY_MS: 800, TRAIN_DELAY_MS: 40 };

export const STEPS: readonly { label: HandLabel; name: string; hint: string }[] = [
  { label: 'open', name: 'Otwarta dłoń', hint: 'Pokaż otwartą dłoń, palce rozsunięte.' },
  { label: 'pointing', name: 'Wskazywanie', hint: 'Palec wskazujący wyprostowany, reszta zgięta. Poruszaj nadgarstkiem.' },
  { label: 'trigger', name: 'Spust', hint: 'Wskazuj, a kciuk dotknij boku palca środkowego.' },
  { label: 'pinch', name: 'Uszczypnięcie', hint: 'Złącz kciuk z palcem wskazującym.' },
  { label: 'fist', name: 'Pięść', hint: 'Zaciśnij pięść.' },
  { label: 'rest', name: 'Ręka w spoczynku', hint: 'Trzymaj rękę luźno, jak w spoczynku.' },
  { label: 'v', name: 'V', hint: 'Wyprostuj dwa palce: wskazujący i środkowy.' },
  { label: 'thumb_up', name: 'Kciuk w górę', hint: 'Pięść z kciukiem skierowanym w górę.' },
  { label: 'thumb_down', name: 'Kciuk w dół', hint: 'Pięść z kciukiem skierowanym w dół.' },
];

const CSS = `
#desk2-tuning{position:fixed;left:50%;top:24px;transform:translateX(-50%);z-index:99999;min-width:320px;max-width:440px;
padding:16px 20px;border-radius:14px;background:rgba(14,16,22,.92);color:#f2f4f8;font:14px/1.4 system-ui,sans-serif;
box-shadow:0 8px 32px rgba(0,0,0,.45);text-align:center}
#desk2-tuning h2{margin:0 0 4px;font-size:20px}#desk2-tuning p{margin:0 0 10px;opacity:.8}
#desk2-tuning .bar{height:6px;border-radius:3px;background:rgba(255,255,255,.15);overflow:hidden}
#desk2-tuning .bar i{display:block;height:100%;width:0;background:#5ac8fa}
#desk2-tuning small{display:block;margin-top:8px;opacity:.6}`;

type Phase = 'idle' | 'running' | 'training';

export class Tuning {
  private phase: Phase = 'idle';
  private index = 0;
  private stepStart = 0;
  private samples: Sample[] = [];
  private counts: number[] = STEPS.map(() => 0);
  private panel?: HTMLElement;

  constructor(private readonly onDone: (msg: string) => void) {}

  get active() { return this.phase !== 'idle'; }
  get step() { return this.phase === 'running' ? STEPS[this.index] : undefined; }
  get recording(): boolean { return this.phase === 'running' && this.now - this.stepStart >= TUNING.READY_MS; }
  private now = 0;

  start(now: number) {
    this.phase = 'running';
    this.index = 0;
    this.stepStart = this.now = now;
    this.samples = [];
    this.counts = STEPS.map(() => 0);
    this.mount();
  }

  cancel() {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.samples = [];
    this.unmount();
  }

  /** Records one frame. Frames without a hand (no/short landmarks) are skipped; time still advances. */
  feed(lm: readonly Point[] | null | undefined, video: Size, scores: Scores | undefined, now: number, side?: string) {
    if (!this.advance(now)) return;
    if (this.phase !== 'running' || !this.recording || !lm || lm.length < 21) return;
    this.samples.push({ x: features(lm, video, scores, side), y: this.index });
    this.counts[this.index]++;
  }

  render(now: number) {
    if (!this.advance(now) || !this.panel) return;
    const step = STEPS[this.index];
    const elapsed = now - this.stepStart;
    const ready = elapsed < TUNING.READY_MS;
    const left = Math.max(0, Math.ceil(((ready ? TUNING.READY_MS : TUNING.POSE_MS) - elapsed) / 1000));
    const fraction = this.phase === 'training' ? 1 : (this.index + Math.min(1, elapsed / TUNING.POSE_MS)) / STEPS.length;
    const set = (selector: string, text: string) => { this.panel!.querySelector(selector)!.textContent = text; };
    if (this.phase === 'training') {
      set('h2', 'Uczę się Twojej dłoni…');
      set('p', 'To potrwa kilka sekund.');
      set('small', '');
    } else {
      set('h2', (this.index + 1) + '/' + STEPS.length + ' · ' + step.name);
      set('p', step.hint);
      set('small', ready ? 'Przygotuj się… ' + left + ' s' : 'Nagrywam… ' + left + ' s');
    }
    (this.panel.querySelector('.bar i') as HTMLElement).style.width = Math.round(fraction * 100) + '%';
  }

  private advance(now: number): boolean {
    if (this.phase !== 'running') return this.phase !== 'idle';
    this.now = now;
    while (this.phase === 'running' && now - this.stepStart >= TUNING.POSE_MS) {
      this.stepStart += TUNING.POSE_MS;
      if (++this.index >= STEPS.length) {
        this.phase = 'training';
        setTimeout(() => this.finish(), TUNING.TRAIN_DELAY_MS);
      }
    }
    return true;
  }

  private finish() {
    if (this.phase !== 'training') return;
    const samples = this.samples;
    const counts = this.counts;
    this.phase = 'idle';
    this.samples = [];
    this.unmount();
    const thin = STEPS.filter((_, i) => counts[i] < AI.MIN_PER_CLASS).map((s) => s.name);
    if (thin.length) {
      this.onDone('Za mało próbek, nie zapisano modelu. Dłoń nie była widoczna przy: ' + thin.join(', ') + '. Spróbuj ponownie.');
      return;
    }
    const { model, accuracy, test } = trainModel(samples);
    const percent = Math.round(accuracy * 100);
    if (accuracy < AI.MIN_ACCURACY) {
      this.onDone('Nie zapisano modelu: skuteczność na próbkach kontrolnych to ' + percent + '% (wymagane ' +
        Math.round(AI.MIN_ACCURACY * 100) + '%). Pozy były zbyt podobne albo dłoń zbyt mała w kadrze. Podejdź bliżej i spróbuj ponownie.');
      return;
    }
    saveModel(model);
    setActiveModel(model);
    this.onDone('Dłoń nauczona. ' + samples.length + ' próbek, skuteczność na próbkach kontrolnych: ' + percent + '% (' + test + ' próbek).');
  }

  private mount() {
    if (typeof document === 'undefined' || this.panel) return;
    if (!document.getElementById('desk2-tuning-style')) {
      const style = document.createElement('style');
      style.id = 'desk2-tuning-style';
      style.textContent = CSS;
      document.head.append(style);
    }
    const panel = document.createElement('div');
    panel.id = 'desk2-tuning';
    panel.innerHTML = '<h2></h2><p></p><div class="bar"><i></i></div><small></small>';
    document.body.append(panel);
    this.panel = panel;
    this.render(this.now);
  }

  private unmount() {
    this.panel?.remove();
    this.panel = undefined;
  }
}
