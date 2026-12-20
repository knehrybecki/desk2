// Camera for the locked screen: MediaPipe face detection only (no hands). Reports once per frame whether a face
// looks at the screen; the caller (FaceUnlockTrigger) decides when to open the system prompt.
import { faceLooksAtScreen } from "@/gestures/faceUnlockModel";
import { Vision } from "@/gestures/vision";

export class FaceUnlockWatch {
  private vision?: Vision;
  private raf = 0;
  private readonly video = document.createElement("video");

  constructor(private readonly onFrame: (now: number, looking: boolean) => void) {
    this.video.muted = true;
    this.video.playsInline = true;
  }

  async start(): Promise<void> {
    if (this.vision) return;
    const vision = new Vision(
      this.video,
      {
        hands: () => undefined,
        face: (result, _video, now) => this.onFrame(now, faceLooksAtScreen(result?.faceLandmarks?.[0])),
        event: () => undefined,
        error: () => undefined,
      },
      true,
    );
    this.vision = vision;
    const cameraP = vision.startCamera();
    const modelsOk = await vision.loadModels();
    const camera = await cameraP;
    if (this.vision !== vision) return;
    if (!modelsOk || camera !== "running") return this.stop();
    const loop = (now: number) => {
      if (this.vision !== vision) return;
      vision.detect(now);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  /** Releases the camera at once. */
  stop(): void {
    cancelAnimationFrame(this.raf);
    this.vision?.stop();
    this.vision = undefined;
  }
}
