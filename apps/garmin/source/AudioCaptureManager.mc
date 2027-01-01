import Toybox.Audio;
import Toybox.Audio.Capture;
import Toybox.Lang;
import Toybox.System;
import Toybox.Timer;

//! Interfejs zdarzeń emitowanych przez AudioCaptureManager do kontrolera aplikacji.
typedef AudioCaptureListener as interface {
    function onAudioChunk(bytes as ByteArray, level as Number) as Void;
    function onAudioTick(elapsedMs as Number) as Void;
    function onAudioComplete(durationMs as Number) as Void;
    function onAudioError(code as String, detail as String) as Void;
};

//! Wybrany profil nagrywania wynegocjowany dynamicznie z firmware'em zegarka.
class AudioProfile {
    public var wireFormat as String;   // "opus" albo "adpcm"
    public var label as String;        // np. "Opus 16 kbps"
    public var sampleRate as Number;   // 16000 albo 8000
    public var useAdpcm as Boolean;    // true, gdy trzeba zakodować LPCM -> IMA ADPCM 4-bit
    public var formatDict as Dictionary;

    public function initialize(
        wFormat as String,
        lbl as String,
        rate as Number,
        encodeAdpcm as Boolean,
        fmtDict as Dictionary
    ) {
        wireFormat = wFormat;
        label = lbl;
        sampleRate = rate;
        useAdpcm = encodeAdpcm;
        formatDict = fmtDict;
    }
}

//! Enkoder 4-bitowego IMA ADPCM zgodny 1:1 z apps/desktop/src-tauri/src/remote_audio.rs.
//! Używany jako Plan B, gdy wczesny firmware Connect IQ 6.0.3 nie obsługuje Ogg/Opus.
class ImaAdpcmEncoder {
    private static const INDEX_TABLE as Array<Number> = [
        -1, -1, -1, -1, 2, 4, 6, 8,
        -1, -1, -1, -1, 2, 4, 6, 8
    ] as Array<Number>;

    private static const STEP_TABLE as Array<Number> = [
        7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31,
        34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143,
        157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658,
        724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024,
        3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
        15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
    ] as Array<Number>;

    private var _stepIndex as Number = 0;

    public function reset() as Void {
        _stepIndex = 0;
    }

    //! Koduje bufor próbek PCM16 LE mono do samowystarczalnej ramki IMA ADPCM:
    //! [predictor: i16 LE][step_index: u8][odd_flag: u8][spakowane 4-bitowe nibble...]
    public function encodePcm16Le(pcm as ByteArray) as ByteArray {
        var sampleCount = pcm.size() / 2;
        if (sampleCount <= 0) {
            return []b;
        }

        var firstSample = readInt16Le(pcm, 0);
        var predictor = firstSample;
        var index = _stepIndex;
        if (index < 0) {
            index = 0;
        } else if (index > 88) {
            index = 88;
        }

        var rest = sampleCount - 1;
        var oddFlag = (rest % 2 == 1) ? 1 : 0;
        var outSize = 4 + ((rest + 1) / 2);
        var out = new [outSize]b;

        out[0] = firstSample & 0xFF;
        out[1] = (firstSample >> 8) & 0xFF;
        out[2] = index & 0xFF;
        out[3] = oddFlag;

        var outPos = 4;
        var hasPending = false;
        var pendingNibble = 0;

        for (var i = 1; i < sampleCount; i++) {
            var sample = readInt16Le(pcm, i * 2);
            var step = STEP_TABLE[index];
            var diff = sample - predictor;
            var nibble = 0;
            if (diff < 0) {
                nibble = 8;
                diff = -diff;
            }
            var delta = step >> 3;
            if (diff >= step) {
                nibble |= 4;
                diff -= step;
                delta += step;
            }
            if (diff >= (step >> 1)) {
                nibble |= 2;
                diff -= (step >> 1);
                delta += (step >> 1);
            }
            if (diff >= (step >> 2)) {
                nibble |= 1;
                delta += (step >> 2);
            }

            if ((nibble & 8) != 0) {
                predictor -= delta;
            } else {
                predictor += delta;
            }
            if (predictor > 32767) {
                predictor = 32767;
            } else if (predictor < -32768) {
                predictor = -32768;
            }

            index += INDEX_TABLE[nibble];
            if (index < 0) {
                index = 0;
            } else if (index > 88) {
                index = 88;
            }

            if (hasPending) {
                out[outPos] = (pendingNibble | (nibble << 4)) & 0xFF;
                outPos++;
                hasPending = false;
            } else {
                pendingNibble = nibble;
                hasPending = true;
            }
        }

        if (hasPending && outPos < outSize) {
            out[outPos] = pendingNibble & 0xFF;
        }

        _stepIndex = index;
        return out;
    }

    private function readInt16Le(buf as ByteArray, offset as Number) as Number {
        var lo = buf[offset] & 0xFF;
        var hi = buf[offset + 1] & 0xFF;
        var v = lo | (hi << 8);
        if (v >= 32768) {
            v -= 65536;
        }
        return v;
    }
}

//! Moduł nagrywania z mikrofonu przez Toybox.Audio.Capture (Connect IQ 9.3+ / API 6.0.3+).
//! Obsługuje wykrywanie formatu (Ogg/Opus 16 kbps -> Plan B LPCM + IMA ADPCM),
//! filtr redukcji szumów FILTER_NREC, limit 20 s oraz błąd CAPTURE_ERR_BACKGROUNDED.
class AudioCaptureManager {
    public static const MAX_RECORD_MS as Number = 20000;
    private static const TICK_MS      as Number = 100;
    // Kod błędu Capture.CAPTURE_ERR_BACKGROUNDED w API 6.0.3
    private static const ERR_CODE_BACKGROUNDED as Number = 3;

    private var _listener as AudioCaptureListener;
    private var _adpcm as ImaAdpcmEncoder;
    private var _profile as AudioProfile?;
    private var _timer as Timer.Timer?;
    private var _recording as Boolean = false;
    private var _stopping as Boolean = false;
    private var _aborted as Boolean = false;
    private var _elapsedMs as Number = 0;

    //! Wewnętrzny delegat odbioru próbek z Toybox.Audio.Capture.
    hidden class CaptureCallbackDelegate {
        private var _owner as AudioCaptureManager;

        public function initialize(owner as AudioCaptureManager) {
            _owner = owner;
        }

        public function onData(audioData as ByteArray) as Void {
            _owner.handleCaptureData(audioData);
        }

        public function onError(error as Capture.Error) as Void {
            _owner.handleCaptureError(error);
        }

        public function onComplete() as Void {
            _owner.handleCaptureComplete();
        }
    }

    public function initialize(listener as AudioCaptureListener) {
        _listener = listener;
        _adpcm = new ImaAdpcmEncoder();
        _profile = detectBestProfile();
    }

    //! Sprawdza dynamicznie obsługiwane formaty (bez zakładania na sztywno jednego modelu).
    public function detectBestProfile() as AudioProfile? {
        if (!(Toybox has :Audio) || !(Audio has :Capture)) {
            return null;
        }

        // 1. Preferowany: Ogg / Opus 16 kHz mono (~16 kbps, ~2 KB/s)
        if ((Audio has :CONTAINER_OGG) && (Audio has :CODEC_OPUS)) {
            var opusFmt = {
                :container => Audio.CONTAINER_OGG,
                :codec     => Audio.CODEC_OPUS,
                :frequency => Audio.FREQ_16_KHZ,
                :channel   => Audio.CHANNEL_MONO
            };
            if (Capture.isFormatSupported(opusFmt as Audio.AudioFormat)) {
                return new AudioProfile("opus", "Opus 16 kbps", 16000, false, opusFmt);
            }
        }

        // 2. Plan B: WAV / LPCM 8 kHz mono -> lokalna kompresja do IMA ADPCM 4-bit (4 KB/s)
        if ((Audio has :CONTAINER_WAV) && (Audio has :CODEC_PCM) && (Audio has :FREQ_8_KHZ)) {
            var pcm8 = {
                :container => Audio.CONTAINER_WAV,
                :codec     => Audio.CODEC_PCM,
                :frequency => Audio.FREQ_8_KHZ,
                :channel   => Audio.CHANNEL_MONO
            };
            if (Capture.isFormatSupported(pcm8 as Audio.AudioFormat)) {
                return new AudioProfile("adpcm", "ADPCM 8 kHz", 8000, true, pcm8);
            }
        }

        // 3. Plan B2: WAV / LPCM 16 kHz mono -> IMA ADPCM 4-bit (8 KB/s)
        if ((Audio has :CONTAINER_WAV) && (Audio has :CODEC_PCM)) {
            var pcm16 = {
                :container => Audio.CONTAINER_WAV,
                :codec     => Audio.CODEC_PCM,
                :frequency => Audio.FREQ_16_KHZ,
                :channel   => Audio.CHANNEL_MONO
            };
            if (Capture.isFormatSupported(pcm16 as Audio.AudioFormat)) {
                return new AudioProfile("adpcm", "ADPCM 16 kHz", 16000, true, pcm16);
            }
        }

        return null;
    }

    //! Zwraca listę wspieranych formatów do przesłania w pakiecie "hi".
    public function getCapabilities() as Array<String> {
        var caps = [] as Array<String>;
        if (_profile != null) {
            caps.add(_profile.wireFormat);
        }
        return caps;
    }

    public function getProfile() as AudioProfile? {
        return _profile;
    }

    public function isRecording() as Boolean {
        return _recording;
    }

    //! Rozpoczyna nagrywanie na pierwszym planie (foreground-only).
    public function start() as Boolean {
        if (_recording) {
            return true;
        }
        if (_profile == null) {
            _profile = detectBestProfile();
        }
        if (_profile == null) {
            _listener.onAudioError("MIC_UNSUPPORTED_FORMAT", "Brak wspieranego formatu Audio.Capture");
            return false;
        }

        _adpcm.reset();
        _elapsedMs = 0;
        _stopping = false;
        _aborted = false;

        var filters = selectFilters();
        // Małe okno bufora (~250 ms), żeby paczki spływały na bieżąco i napędzały falę głosu
        var windowBytes = _profile.useAdpcm ? 4096 : 1024;
        var settings = {
            :format               => _profile.formatDict as Audio.AudioFormat,
            :windowSize           => windowBytes,
            :windowFilledBehavior => Capture.WINDOW_FILLED_CONTINUE,
            :filters              => filters
        };

        try {
            var cb = new CaptureCallbackDelegate(self);
            Capture.initializeAudioCapture(cb as Capture.Callbacks, settings as Capture.Settings);
            Capture.start();
            _recording = true;
            startTickTimer();
            System.println("[DeskVoice] Audio capture started: " + _profile.label);
            return true;
        } catch (ex instanceof Capture.InitializationFailedException) {
            var errCode = ex.getError();
            System.println("[DeskVoice] Capture init failed: " + errCode);
            handleCaptureError(errCode);
            return false;
        } catch (ex instanceof Lang.Exception) {
            var errMsg = ex.getErrorMessage();
            var detail = (errMsg != null) ? errMsg : "Capture init error";
            System.println("[DeskVoice] Capture exception: " + detail);
            _listener.onAudioError("MIC_INIT_FAILED", detail);
            return false;
        }
    }

    //! Normalne zakończenie nagrywania (użytkownik kliknął Wyślij / START lub upłynęło 20 s).
    public function stop() as Void {
        if (!_recording || _stopping) {
            return;
        }
        _stopping = true;
        stopTickTimer();
        try {
            Capture.stop();
        } catch (ex instanceof Lang.Exception) {
            System.println("[DeskVoice] Capture stop exception: " + ex.getErrorMessage());
            _recording = false;
            _stopping = false;
            _listener.onAudioComplete(_elapsedMs);
        }
    }

    //! Natychmiastowe przerwanie i odrzucenie nagrania (BACK / zamknięcie aplikacji).
    public function abort() as Void {
        stopTickTimer();
        if (!_recording) {
            return;
        }
        _aborted = true;
        _recording = false;
        _stopping = false;
        try {
            Capture.stop();
        } catch (ex instanceof Lang.Exception) {
            System.println("[DeskVoice] Capture abort stop ignored");
        }
    }

    public function handleCaptureData(audioData as ByteArray) as Void {
        if (_aborted || audioData.size() == 0) {
            return;
        }
        var profile = _profile;
        if (profile == null) {
            return;
        }

        var level = estimateLevel(audioData, profile.useAdpcm);
        var payload = audioData;
        if (profile.useAdpcm) {
            payload = _adpcm.encodePcm16Le(audioData);
        }
        if (payload.size() > 0) {
            _listener.onAudioChunk(payload, level);
        }
    }

    public function handleCaptureError(error as Capture.Error) as Void {
        stopTickTimer();
        _recording = false;
        _stopping = false;
        if (_aborted) {
            return;
        }
        var isBackgrounded = false;
        if (Capture has :CAPTURE_ERR_BACKGROUNDED) {
            isBackgrounded = (error == Capture.CAPTURE_ERR_BACKGROUNDED);
        } else if ((error as Number) == ERR_CODE_BACKGROUNDED) {
            isBackgrounded = true;
        }

        if (isBackgrounded) {
            System.println("[DeskVoice] Audio error: CAPTURE_ERR_BACKGROUNDED");
            _listener.onAudioError("MIC_BACKGROUNDED", "CAPTURE_ERR_BACKGROUNDED");
        } else {
            System.println("[DeskVoice] Audio error code: " + error);
            _listener.onAudioError("MIC_CAPTURE_ERROR", "ERR_" + error);
        }
    }

    public function handleCaptureComplete() as Void {
        stopTickTimer();
        _recording = false;
        _stopping = false;
        if (_aborted) {
            return;
        }
        System.println("[DeskVoice] Audio capture complete: " + _elapsedMs + " ms");
        _listener.onAudioComplete(_elapsedMs);
    }

    public function onTimerTick() as Void {
        if (!_recording) {
            stopTickTimer();
            return;
        }
        _elapsedMs += TICK_MS;
        _listener.onAudioTick(_elapsedMs);
        if (_elapsedMs >= MAX_RECORD_MS) {
            stop();
        }
    }

    private function selectFilters() as Array<Capture.Filter> {
        var result = [] as Array<Capture.Filter>;
        if (!(Capture has :getSupportedFilters) || !(Capture has :FILTER_NREC)) {
            return result;
        }
        var supported = Capture.getSupportedFilters();
        for (var i = 0; i < supported.size(); i++) {
            if (supported[i] == Capture.FILTER_NREC) {
                result.add(Capture.FILTER_NREC);
                break;
            }
        }
        return result;
    }

    //! Szacuje przybliżony poziom sygnału (15..100) do wizualizacji fali na tarczy.
    private function estimateLevel(data as ByteArray, isPcm16 as Boolean) as Number {
        var size = data.size();
        if (size < 4) {
            return 24;
        }
        var sum = 0;
        var samples = 0;
        if (isPcm16) {
            var step = 16;
            for (var i = 0; i + 1 < size; i += step) {
                var lo = data[i] & 0xFF;
                var hi = data[i + 1] & 0xFF;
                var v = lo | (hi << 8);
                if (v >= 32768) {
                    v -= 65536;
                }
                if (v < 0) {
                    v = -v;
                }
                sum += v;
                samples++;
            }
            if (samples == 0) {
                return 24;
            }
            var avg = sum / samples;
            var scaled = 16 + ((avg * 84) / 6000);
            return (scaled > 100) ? 100 : scaled;
        } else {
            // Dla strumienia skompresowanego Ogg/Opus używamy gęstości bajtów w ramce jako lekkiego wskaźnika aktywności
            var stride = (size > 64) ? (size / 32) : 1;
            for (var j = 0; j < size; j += stride) {
                var b = (data[j] & 0xFF) - 128;
                if (b < 0) {
                    b = -b;
                }
                sum += b;
                samples++;
            }
            if (samples == 0) {
                return 30;
            }
            var meanDev = sum / samples;
            var lvl = 20 + ((meanDev * 80) / 80);
            return (lvl > 100) ? 100 : lvl;
        }
    }

    private function startTickTimer() as Void {
        stopTickTimer();
        _timer = new Timer.Timer();
        _timer.start(method(:onTimerTick), TICK_MS, true);
    }

    private function stopTickTimer() as Void {
        if (_timer != null) {
            _timer.stop();
            _timer = null;
        }
    }
}
