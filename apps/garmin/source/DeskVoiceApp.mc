import Toybox.Application;
import Toybox.Attention;
import Toybox.Lang;
import Toybox.System;
import Toybox.Timer;
import Toybox.WatchUi;

//! Punkt wejścia i kontroler aplikacji „Powiedz do Deska” (Connect IQ 9.3+ / API 6.0.3+).
//! Startuje domyślnie w ekranie Gotowości, spina AudioCaptureManager + BleProtocol + MainView.
class DeskVoiceApp extends Application.AppBase {
    private static const SPINNER_TICK_MS as Number = 120;

    private var _state as AppState;
    private var _audio as AudioCaptureManager;
    private var _ble as BleProtocol;
    private var _spinnerTimer as Timer.Timer?;

    public function initialize() {
        Application.AppBase.initialize();
        _state = new AppState();
        _audio = new AudioCaptureManager(self as AudioCaptureListener);
        _ble = new BleProtocol(self as BleProtocolListener);
    }

    public function onStart(state as Dictionary?) as Void {
        _ble.registerIncomingMessages();
        // Pobierz świeżą listę komputerów z aplikacji Desk na telefonie (jeśli BT połączony)
        _ble.sendHello(_audio.getCapabilities());
    }

    public function onStop(state as Dictionary?) as Void {
        stopSpinnerTimer();
        _audio.abort();
        _ble.shutdown();
    }

    public function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        var view = new MainView(_state);
        var delegate = new MainDelegate(self, view);
        return [view, delegate];
    }

    public function getAppState() as AppState {
        return _state;
    }

    // -------------------------------------------------------------------------
    // Akcje wywoływane z MainDelegate (przyciski fizyczne + dotyk)
    // -------------------------------------------------------------------------

    //! Rozpoczyna dyktowanie polecenia głosowego na wybranym komputerze (do Rozmów głosowych).
    public function startDictation() as Void {
        stopSpinnerTimer();

        if (!_ble.isPhoneConnected()) {
            showMappedError("BLE_NO_PHONE", "");
            return;
        }

        var pc = _state.getSelectedComputer();
        if (pc != null && !pc.online) {
            showMappedError("IROH_UNREACHABLE", "");
            return;
        }

        var profile = _audio.getProfile();
        if (profile == null) {
            profile = _audio.detectBestProfile();
        }
        if (profile == null) {
            showMappedError("MIC_UNSUPPORTED_FORMAT", "");
            return;
        }

        var targetId = (pc != null) ? pc.id : "";
        if (!_ble.beginSession(targetId, profile.wireFormat, profile.sampleRate)) {
            return;
        }

        _state.resetForRecording(profile.label);
        if (!_audio.start()) {
            _ble.cancelSession();
            return;
        }

        vibrateShort(35, 60);
        WatchUi.requestUpdate();
    }

    //! Kończy nagrywanie i przechodzi do ekranu Wysyłania (dokończenie paczek BLE + STT + Agent).
    public function finishDictation() as Void {
        if (_state.screen != AppState.STATE_RECORDING) {
            return;
        }
        vibrateShort(35, 45);
        _state.screen = AppState.STATE_SENDING;
        _state.sendPhase = AppState.PHASE_BLE;
        startSpinnerTimer();
        _audio.stop();
        WatchUi.requestUpdate();
    }

    //! Anuluje bieżące nagrywanie albo wysyłanie i wraca do ekranu Gotowości.
    public function cancelActiveFlow() as Void {
        stopSpinnerTimer();
        _audio.abort();
        _ble.cancelSession();
        _state.screen = AppState.STATE_READY;
        WatchUi.requestUpdate();
    }

    public function returnToReady() as Void {
        stopSpinnerTimer();
        _state.screen = AppState.STATE_READY;
        WatchUi.requestUpdate();
    }

    public function openComputerPicker() as Void {
        if (!_state.hasMultipleComputers()) {
            return;
        }
        stopSpinnerTimer();
        _state.screen = AppState.STATE_PICKER;
        syncPickerScroll();
        WatchUi.requestUpdate();
    }

    public function movePickerSelection(delta as Number) as Void {
        if (!_state.hasMultipleComputers()) {
            return;
        }
        _state.selectComputer(_state.selectedIndex + delta);
        syncPickerScroll();
        WatchUi.requestUpdate();
    }

    public function pickVisibleRow(visibleRow as Number) as Void {
        var idx = _state.pickerScroll + visibleRow;
        if (idx >= 0 && idx < _state.computers.size()) {
            _state.selectComputer(idx);
            confirmComputerPicker();
        }
    }

    public function confirmComputerPicker() as Void {
        _state.screen = AppState.STATE_READY;
        WatchUi.requestUpdate();
    }

    public function retryFromError() as Void {
        _ble.sendHello(_audio.getCapabilities());
        if (_state.errorAllowPicker && _state.errorCode.equals("IROH_UNREACHABLE")) {
            openComputerPicker();
            return;
        }
        returnToReady();
    }

    // -------------------------------------------------------------------------
    // AudioCaptureListener
    // -------------------------------------------------------------------------

    public function onAudioChunk(bytes as ByteArray, level as Number) as Void {
        _state.pushWaveLevel(level);
        _ble.enqueueAudioBytes(bytes);
        if (_state.screen == AppState.STATE_RECORDING) {
            WatchUi.requestUpdate();
        }
    }

    public function onAudioTick(elapsedMs as Number) as Void {
        _state.recordElapsedMs = elapsedMs;
        if (_state.screen == AppState.STATE_RECORDING) {
            WatchUi.requestUpdate();
        }
    }

    public function onAudioComplete(durationMs as Number) as Void {
        _state.recordElapsedMs = durationMs;
        if (_state.screen == AppState.STATE_RECORDING) {
            _state.screen = AppState.STATE_SENDING;
            _state.sendPhase = AppState.PHASE_BLE;
            startSpinnerTimer();
        }
        _ble.finishSession(durationMs);
        WatchUi.requestUpdate();
    }

    public function onAudioError(code as String, detail as String) as Void {
        stopSpinnerTimer();
        _ble.cancelSession();
        vibrateShort(60, 85);
        showMappedError(code, detail);
    }

    // -------------------------------------------------------------------------
    // BleProtocolListener
    // -------------------------------------------------------------------------

    public function onPhoneComputerList(entries as Array<ComputerEntry>, activeIndex as Number) as Void {
        _state.applyComputerList(entries, activeIndex);
        if (_state.screen == AppState.STATE_READY || _state.screen == AppState.STATE_PICKER) {
            syncPickerScroll();
            WatchUi.requestUpdate();
        }
    }

    public function onBleTransferProgress(sentChunks as Number, ackedChunks as Number, totalChunks as Number) as Void {
        _state.sentChunks = sentChunks;
        _state.ackedChunks = ackedChunks;
        _state.totalChunks = totalChunks;
        if (_state.screen == AppState.STATE_SENDING) {
            WatchUi.requestUpdate();
        }
    }

    public function onPhoneProgress(phase as String, interimText as String) as Void {
        if (phase.equals("agent")) {
            _state.sendPhase = AppState.PHASE_AGENT;
        } else {
            _state.sendPhase = AppState.PHASE_STT;
        }
        if (interimText.length() > 0) {
            _state.replyHeardText = interimText;
        }
        if (_state.screen == AppState.STATE_SENDING) {
            WatchUi.requestUpdate();
        }
    }

    public function onPhoneReply(
        agentName as String,
        agentBrand as String,
        heardText as String,
        bodyText as String,
        truncated as Boolean,
        needsApproval as Boolean
    ) as Void {
        stopSpinnerTimer();
        _state.replyAgentName = agentName;
        _state.replyAgentBrand = agentBrand;
        if (heardText.length() > 0) {
            _state.replyHeardText = heardText;
        }
        _state.replyBodyText = bodyText;
        _state.replyTruncated = truncated;
        _state.replyNeedsApproval = needsApproval;
        _state.screen = AppState.STATE_REPLY;

        vibrateShort(needsApproval ? 80 : 40, needsApproval ? 85 : 55);
        WatchUi.requestUpdate();
    }

    public function onPhoneError(code as String, message as String) as Void {
        stopSpinnerTimer();
        _audio.abort();
        vibrateShort(60, 85);
        showMappedError(code, message);
    }

    // -------------------------------------------------------------------------
    // Pomocniki prywatne
    // -------------------------------------------------------------------------

    public function onSpinnerTick() as Void {
        if (_state.screen != AppState.STATE_SENDING) {
            stopSpinnerTimer();
            return;
        }
        _state.spinnerAngle = (_state.spinnerAngle + 30) % 360;
        WatchUi.requestUpdate();
    }

    private function startSpinnerTimer() as Void {
        stopSpinnerTimer();
        _spinnerTimer = new Timer.Timer();
        _spinnerTimer.start(method(:onSpinnerTick), SPINNER_TICK_MS, true);
    }

    private function stopSpinnerTimer() as Void {
        if (_spinnerTimer != null) {
            _spinnerTimer.stop();
            _spinnerTimer = null;
        }
    }

    private function syncPickerScroll() as Void {
        var idx = _state.selectedIndex;
        if (idx < _state.pickerScroll) {
            _state.pickerScroll = idx;
        } else if (idx >= _state.pickerScroll + 3) {
            _state.pickerScroll = idx - 2;
        }
        if (_state.pickerScroll < 0) {
            _state.pickerScroll = 0;
        }
    }

    private function showMappedError(code as String, detail as String) as Void {
        var title = loadStr(Rez.Strings.ErrNoPhoneTitle, "Brak telefonu");
        var desc = loadStr(Rez.Strings.ErrNoPhoneDesc, "Zbliż telefon i sprawdź Bluetooth oraz Garmin Connect.");
        var allowPicker = false;

        if (code.equals("IOS_APP_SUSPENDED")) {
            title = loadStr(Rez.Strings.ErrIosTitle, "Otwórz Desk na telefonie");
            desc = loadStr(Rez.Strings.ErrIosDesc, "System uśpił Desk w tle. Otwórz go raz i ponów.");
        } else if (code.equals("IROH_UNREACHABLE") || code.equals("PC_LOCKED")) {
            title = loadStr(Rez.Strings.ErrPcOffTitle, "Komputer nie odpowiada");
            desc = (detail.length() > 0) ? detail : loadStr(Rez.Strings.ErrPcOffDesc, "Komputer jest uśpiony albo Desk nie działa.");
            allowPicker = true;
        } else if (code.equals("MIC_BACKGROUNDED")) {
            title = loadStr(Rez.Strings.ErrMicBgTitle, "Nagrywanie przerwane");
            desc = loadStr(Rez.Strings.ErrMicBgDesc, "Mikrofon działa tylko na otwartym ekranie.");
        } else if (code.equals("MIC_UNSUPPORTED_FORMAT") || code.equals("MIC_INIT_FAILED")) {
            title = loadStr(Rez.Strings.ErrMicFmtTitle, "Brak wsparcia audio");
            desc = loadStr(Rez.Strings.ErrMicFmtDesc, "Zegarek nie udostępnia wymaganego formatu audio.");
        } else if (detail.length() > 0 && !code.equals("BLE_NO_PHONE")) {
            title = "Błąd wysyłania";
            desc = detail;
        }

        _state.setError(code, title, desc, allowPicker);
        WatchUi.requestUpdate();
    }

    private function vibrateShort(durationMs as Number, dutyCycle as Number) as Void {
        if (Attention has :vibrate) {
            var vibe = [new Attention.VibeProfile(dutyCycle, durationMs)];
            Attention.vibrate(vibe);
        }
    }

    private function loadStr(resId as ResourceId, fallback as String) as String {
        var val = WatchUi.loadResource(resId);
        if (val instanceof String) {
            return val as String;
        }
        return fallback;
    }
}
