import type { WebContents } from 'electron';

interface Power {
  start(type: 'prevent-app-suspension'): number;
  stop(id: number): void;
}

export class MediaHub {
  readonly states = new Map<number, MediaState>();
  readonly audible = new Set<number>();
  private blocker?: number;
  private release?: ReturnType<typeof setTimeout>;

  constructor(private power: Power, private changed: () => void) {}

  report(id: number, state: MediaState) {
    this.states.delete(id);
    this.states.set(id, state);
    this.changed();
  }

  setAudible(id: number, active: boolean) {
    if (active) {
      this.audible.add(id);
      clearTimeout(this.release);
      this.release = undefined;
      this.blocker ??= this.power.start('prevent-app-suspension');
    } else {
      this.audible.delete(id);
      if (!this.audible.size && this.blocker !== undefined && !this.release) {
        this.release = setTimeout(() => this.stop(), 30_000);
      }
    }
    this.changed();
  }

  get player() {
    const states = [...this.states].reverse();
    const id = [...this.audible].at(-1) ?? states.find(([, s]) => s.playing)?.[0] ?? states[0]?.[0];
    if (id === undefined) return;
    const state = this.states.get(id);
    return { id, playing: this.audible.has(id) || !!state?.playing,
      title: state?.title || '', artist: state?.artist || '' };
  }

  remove(id: number) {
    this.states.delete(id);
    this.setAudible(id, false);
  }

  control(contents: WebContents, command: MediaCommand) {
    const action = command === 'toggle' ? command : command + 'track';
    void contents.executeJavaScript(
      'window.__nyxMediaControl && window.__nyxMediaControl(' + JSON.stringify(action) + ')', true
    ).catch(() => {});
  }

  stop() {
    clearTimeout(this.release);
    this.release = undefined;
    if (this.blocker !== undefined) this.power.stop(this.blocker);
    this.blocker = undefined;
  }
}
