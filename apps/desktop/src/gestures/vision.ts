import { FaceLandmarker, FilesetResolver, GestureRecognizer } from '@mediapipe/tasks-vision';
import { api, isTauriRuntime } from '@/lib/api';
import { AI } from './classifier';
import type { HandDetection } from './hands';
import { errorText, type Size } from './shared';
import { classifyCameraError, modelProblem, type CameraStatus } from './liveModel';

type FrameHandlers = {
  hands: (hands: HandDetection[], video: Size, now: number, dt: number) => void;
  face: (result: ReturnType<FaceLandmarker['detectForVideo']> | null, video: Size, now: number, dt: number) => void;
  event: (type: string, data?: object) => void;
  error: (message: string) => void;
  cameraLost?: (status: CameraStatus) => void;
};

export class Vision {
  private hand?: GestureRecognizer;
  private face?: FaceLandmarker;
  private lastVideoTime = -1;
  private lastFrame = 0;
  private lastFaceFrame = 0;
  private frameCount = 0;
  private stream?: MediaStream;
  private stopped = false;
  private readonly detectionErrors = new Set<string>();
  readonly size: Size = { width: 1280, height: 720 };

  /** `faceOnly` loads and runs just the face model (the locked screen watches for a face, never for hands). */
  constructor(readonly camera: HTMLVideoElement, private readonly handlers: FrameHandlers, private readonly faceOnly = false, private readonly handsOnly = false) {}

  /** Resolves to the camera state; `running` only when frames are flowing. */
  async startCamera(): Promise<CameraStatus> {
    try {
      if (!navigator.mediaDevices?.getUserMedia) return 'none';
      // In unbundled macOS `tauri dev`, calling WebKit getUserMedia triggers a host-process
      // TCC camera access check under `node` and terminates the app with SIGABRT.
      if (isTauriRuntime()) {
        const env = await api.gestureEnvironment().catch(() => ({ sleeping: false, revision: 0, cameraAllowed: true }));
        if (env.cameraAllowed === false) {
          this.handlers.error('Kamera jest wyłączona w trybie dev bez paczki .app (zabezpieczenie macOS TCC).');
          return 'denied';
        }
      }
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 1280, height: 720, facingMode: 'user' },
        audio: false,
      });
      if (this.stopped) {
        this.stream.getTracks().forEach((track) => track.stop());
        return 'off';
      }
      this.camera.srcObject = this.stream;
      await this.camera.play();
      const track = this.stream.getVideoTracks()[0];
      track?.addEventListener('ended', () => {
        if (!this.stopped) this.handlers.cameraLost?.('none');
      }, { once: true });
      this.handlers.event('camera', {
        vw: this.camera.videoWidth, vh: this.camera.videoHeight, label: track?.label, settings: track?.getSettings(),
      });
      return 'running';
    } catch (error) {
      this.handlers.error('Kamera: ' + errorText(error));
      return classifyCameraError(error);
    }
  }

  /** Resolves true when the hand model is ready (face tracking is optional). */
  async loadModels(): Promise<boolean> {
    try {
      const assets = import.meta.env.BASE_URL;
      // MediaPipe hangs on a non-model body (e.g. dev-server index.html): verify the bytes first.
      const load = async (name: string) => {
        const res = await fetch(assets + 'models/' + name + '.task');
        const bytes = new Uint8Array(await res.arrayBuffer());
        const problem = modelProblem({ ok: res.ok, status: res.status, contentType: res.headers.get('content-type') }, bytes.subarray(0, 16));
        if (problem) throw new Error(name + ': ' + problem);
        return bytes;
      };
      const [handModel, faceModel] = await Promise.all([this.faceOnly ? null : load('gesture_recognizer'), this.handsOnly ? null : load('face_landmarker')]);
      if (this.stopped) return false;
      const fileset = await FilesetResolver.forVisionTasks(assets + 'mediapipe');
      const hand = (delegate: 'GPU' | 'CPU', model: Uint8Array) => GestureRecognizer.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: model, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5,
        cannedGesturesClassifierOptions: { maxResults: AI.GESTURES.length, scoreThreshold: 0 },
      });
      if (handModel) {
        try {
          this.hand = await hand('GPU', handModel);
        } catch (error) {
          this.handlers.event('error', { e: 'MediaPipe GPU: ' + errorText(error) });
          this.hand = await hand('CPU', handModel);
        }
        if (this.stopped) {
          this.hand.close();
          return false;
        }
      }
      this.handlers.event('vision_ready');
      if (!faceModel) return !this.stopped;
      try {
        this.face = await FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: faceModel, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numFaces: 1,
          minFaceDetectionConfidence: 0.5,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
        if (this.stopped) this.face.close();
      } catch (error) {
        this.handlers.error('Śledzenie twarzy: ' + errorText(error));
        if (this.faceOnly) return false;
      }
      return true;
    } catch (error) {
      this.handlers.error('MediaPipe: ' + errorText(error));
      return false;
    }
  }

  detect(now: number): boolean {
    const cam = this.camera;
    if (!(this.hand || this.face) || cam.readyState < 2 || cam.currentTime === this.lastVideoTime) return false;
    this.lastVideoTime = cam.currentTime;
    this.size.width = cam.videoWidth;
    this.size.height = cam.videoHeight;
    this.frameCount++;
    const dt = this.lastFrame ? Math.min(0.1, (now - this.lastFrame) / 1000) : 0;
    this.lastFrame = now;
    if (this.face && this.frameCount % 2 === 0) {
      const faceDt = this.lastFaceFrame ? Math.min(0.2, (now - this.lastFaceFrame) / 1000) : 0;
      this.lastFaceFrame = now;
      try {
        this.handlers.face(this.face.detectForVideo(cam, now), this.size, now, faceDt);
      } catch (error) {
        this.handlers.face(null, this.size, now, faceDt);
        this.reportDetectionError('Twarz', error);
      }
    }
    if (!this.hand) return true;
    try {
      const result = this.hand.recognizeForVideo(cam, now);
      const hands = result.landmarks.map((landmarks, i) => {
        const category = result.handedness[i]?.[0];
        const scores: Record<string, number> = {};
        for (const g of result.gestures[i] ?? []) scores[g.categoryName] = g.score;
        return { landmarks, side: category?.score >= 0.75 ? category.categoryName : undefined, scores };
      });
      this.handlers.hands(hands, this.size, now, dt);
    } catch (error) {
      this.reportDetectionError('Dłonie', error);
    }
    return true;
  }

  private reportDetectionError(label: string, error: unknown) {
    if (this.detectionErrors.has(label)) return;
    this.detectionErrors.add(label);
    this.handlers.error(label + ': ' + errorText(error));
  }

  stop() {
    this.stopped = true;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.camera.srcObject = null;
    this.hand?.close();
    this.face?.close();
    this.hand = this.face = undefined;
  }
}
