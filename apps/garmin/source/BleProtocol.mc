import Toybox.Communications;
import Toybox.Lang;
import Toybox.System;
import Toybox.Timer;

//! Zdarzenia protokołu BLE przekazywane z telefonu do kontrolera aplikacji.
typedef BleProtocolListener as interface {
    function onPhoneComputerList(entries as Array<ComputerEntry>, activeIndex as Number) as Void;
    function onBleTransferProgress(sentChunks as Number, ackedChunks as Number, totalChunks as Number) as Void;
    function onPhoneProgress(phase as String, interimText as String) as Void;
    function onPhoneReply(
        agentName as String,
        agentBrand as String,
        heardText as String,
        bodyText as String,
        truncated as Boolean,
        needsApproval as Boolean
    ) as Void;
    function onPhoneError(code as String, message as String) as Void;
};

//! Jedna paczka w kolejce nadawczej BLE (numerowana, z możliwością ponowienia).
class OutgoingPacket {
    public var kind as String;          // "hi" | "b" | "d" | "e" | "x"
    public var seq as Number;           // numer paczki dla "d", -1 dla sterujących
    public var needsPhoneAck as Boolean;
    public var payload as Dictionary;

    public function initialize(
        packetKind as String,
        sequence as Number,
        waitAck as Boolean,
        dict as Dictionary
    ) {
        kind = packetKind;
        seq = sequence;
        needsPhoneAck = waitAck;
        payload = dict;
    }
}

//! Kontrakt i niezawodny transport paczek BLE (384–512 B) przez Toybox.Communications.
//! Zaprojektowany 1:1 pod przyszły mostek w apps/mobile/modules/desk-garmin (patrz PROTOCOL.md).
class BleProtocol {
    public static const PROTOCOL_VERSION  as Number = 1;
    // Bezpieczny rozmiar jednej paczki binarnej ByteArray w oknie 384–512 B
    public static const CHUNK_BYTES       as Number = 448;
    // Limit kolejki w pamięci RAM zegarka (ok. 120 paczek * 448 B ≈ 53 KB — chroni przed OOM)
    public static const MAX_QUEUED_CHUNKS as Number = 120;
    public static const MAX_RETRIES       as Number = 3;
    public static const ACK_TIMEOUT_MS    as Number = 3500;
    public static const HELLO_TIMEOUT_MS  as Number = 4000;
    public static const REPLY_TIMEOUT_MS  as Number = 45000;

    private var _listener as BleProtocolListener;
    private var _queue as Array<OutgoingPacket> = [] as Array<OutgoingPacket>;
    private var _inFlight as OutgoingPacket?;
    private var _txComplete as Boolean = false;
    private var _phoneAcked as Boolean = false;
    private var _retries as Number = 0;

    private var _sessionSeq as Number = 0;
    private var _activeSessionId as String = "";
    private var _nextChunkIndex as Number = 0;
    private var _ackedChunks as Number = 0;
    private var _sentChunks as Number = 0;
    private var _pendingEndMs as Number = -1;
    private var _awaitingReply as Boolean = false;
    private var _awaitingHello as Boolean = false;

    private var _timeoutTimer as Timer.Timer?;

    //! Listener zakończenia pojedynczego wywołania Communications.transmit().
    hidden class TxListener extends Communications.ConnectionListener {
        private var _owner as BleProtocol;
        private var _packet as OutgoingPacket;

        public function initialize(owner as BleProtocol, packet as OutgoingPacket) {
            Communications.ConnectionListener.initialize();
            _owner = owner;
            _packet = packet;
        }

        public function onComplete() as Void {
            _owner.handleTransmitComplete(_packet);
        }

        public function onError() as Void {
            _owner.handleTransmitError(_packet);
        }
    }

    public function initialize(listener as BleProtocolListener) {
        _listener = listener;
        registerIncomingMessages();
    }

    //! Rejestruje odbiór wiadomości z aplikacji Desk na telefonie (Connect IQ Mobile SDK).
    public function registerIncomingMessages() as Void {
        if (Communications has :registerForPhoneAppMessages) {
            Communications.registerForPhoneAppMessages(method(:onPhoneMessage));
        }
    }

    //! Sprawdza, czy zegarek ma aktywne połączenie Bluetooth z telefonem.
    public function isPhoneConnected() as Boolean {
        var settings = System.getDeviceSettings();
        return settings.phoneConnected;
    }

    //! Wysyła powitanie "hi", aby pobrać aktualną listę komputerów z telefonu.
    public function sendHello(audioCaps as Array<String>) as Void {
        if (!isPhoneConnected()) {
            return;
        }
        _awaitingHello = true;
        var dict = {
            "t"   => "hi",
            "v"   => PROTOCOL_VERSION,
            "cap" => audioCaps,
            "src" => "garmin"
        };
        enqueue(new OutgoingPacket("hi", -1, false, dict));
    }

    //! Rozpoczyna nową sesję dyktowania do wybranego komputera (zawsze do Rozmów głosowych).
    public function beginSession(
        computerShortId as String,
        wireFormat as String,
        sampleRate as Number
    ) as Boolean {
        if (!isPhoneConnected()) {
            _listener.onPhoneError("BLE_NO_PHONE", "Bluetooth disconnected");
            return false;
        }

        resetTransferState();
        _sessionSeq++;
        _activeSessionId = "g" + _sessionSeq.toString();

        var dict = {
            "t"   => "b",
            "s"   => _activeSessionId,
            "c"   => computerShortId,
            "f"   => wireFormat,
            "sr"  => sampleRate,
            "dst" => "voice"
        };
        enqueue(new OutgoingPacket("b", -1, true, dict));
        return true;
    }

    //! Dzieli bufor audio na paczki po CHUNK_BYTES (448 B) i dopisuje je do kolejki BLE.
    public function enqueueAudioBytes(bytes as ByteArray) as Void {
        if (_activeSessionId.length() == 0) {
            return;
        }
        var total = bytes.size();
        var offset = 0;
        while (offset < total) {
            if (_queue.size() >= MAX_QUEUED_CHUNKS) {
                System.println("[DeskVoice] BLE queue cap reached — dropping tail chunk");
                break;
            }
            var end = offset + CHUNK_BYTES;
            if (end > total) {
                end = total;
            }
            var slice = bytes.slice(offset, end);
            var seq = _nextChunkIndex;
            _nextChunkIndex++;
            var dict = {
                "t" => "d",
                "s" => _activeSessionId,
                "i" => seq,
                "b" => slice
            };
            enqueue(new OutgoingPacket("d", seq, true, dict));
            offset = end;
        }
        _listener.onBleTransferProgress(_sentChunks, _ackedChunks, _nextChunkIndex);
    }

    //! Oznacza koniec nagrania; wysyła ramkę "e" po wysłaniu wszystkich zakolejkowanych paczek "d".
    public function finishSession(durationMs as Number) as Void {
        if (_activeSessionId.length() == 0) {
            return;
        }
        _pendingEndMs = durationMs;
        var dict = {
            "t"  => "e",
            "s"  => _activeSessionId,
            "n"  => _nextChunkIndex,
            "ms" => durationMs
        };
        enqueue(new OutgoingPacket("e", -1, true, dict));
        _listener.onBleTransferProgress(_sentChunks, _ackedChunks, _nextChunkIndex);
    }

    //! Anuluje bieżącą sesję i czyści kolejkę paczek.
    public function cancelSession() as Void {
        var sid = _activeSessionId;
        resetTransferState();
        if (sid.length() > 0 && isPhoneConnected()) {
            var dict = {
                "t" => "x",
                "s" => sid
            };
            enqueue(new OutgoingPacket("x", -1, false, dict));
        }
    }

    //! Zatrzymuje timery przy zamykaniu aplikacji.
    public function shutdown() as Void {
        stopTimeoutTimer();
        _queue = [] as Array<OutgoingPacket>;
        _inFlight = null;
        _awaitingReply = false;
        _awaitingHello = false;
    }

    //! Odbiór wiadomości z telefonu (wywoływane przez Connect IQ runtime).
    public function onPhoneMessage(msg as Communications.PhoneAppMessage) as Void {
        var raw = msg.data;
        if (!(raw instanceof Dictionary)) {
            return;
        }
        var d = raw as Dictionary;
        var typeVal = d.get("t");
        if (!(typeVal instanceof String)) {
            return;
        }
        var msgType = typeVal as String;

        if (msgType.equals("st")) {
            _awaitingHello = false;
            handleComputerListMessage(d);
            return;
        }

        // Pozostałe komunikaty dotyczą aktywnej sesji
        var sidVal = d.get("s");
        if (_activeSessionId.length() == 0 || !(sidVal instanceof String) || !(sidVal as String).equals(_activeSessionId)) {
            return;
        }

        if (msgType.equals("k")) {
            handleAckMessage(d);
        } else if (msgType.equals("pr")) {
            handleProgressMessage(d);
        } else if (msgType.equals("ok")) {
            handleReplyMessage(d);
        } else if (msgType.equals("er")) {
            handleErrorMessage(d);
        }
    }

    public function handleTransmitComplete(packet as OutgoingPacket) as Void {
        if (_inFlight != packet) {
            return;
        }
        _txComplete = true;
        if (packet.kind.equals("d")) {
            if (packet.seq + 1 > _sentChunks) {
                _sentChunks = packet.seq + 1;
            }
            _listener.onBleTransferProgress(_sentChunks, _ackedChunks, _nextChunkIndex);
        }
        if (!packet.needsPhoneAck || _phoneAcked) {
            completeInFlightPacket(packet);
        }
    }

    public function handleTransmitError(packet as OutgoingPacket) as Void {
        if (_inFlight != packet) {
            return;
        }
        stopTimeoutTimer();
        if (!isPhoneConnected()) {
            failTransfer("BLE_NO_PHONE", "Phone disconnected during transmit");
            return;
        }
        retryOrFail(packet, "BLE_TRANSMIT_ERROR");
    }

    public function onPacketTimeout() as Void {
        _timeoutTimer = null;
        if (_awaitingReply) {
            _awaitingReply = false;
            failTransfer("AGENT_TIMEOUT", "No reply from agent within 45 s");
            return;
        }
        var pkt = _inFlight;
        if (pkt == null) {
            return;
        }
        if (!isPhoneConnected()) {
            failTransfer("BLE_NO_PHONE", "Bluetooth link lost");
            return;
        }
        // Brak ACK na otwarcie sesji mimo włączonego BT oznacza najczęściej uśpioną aplikację Desk (iOS)
        var errCode = pkt.kind.equals("b") ? "IOS_APP_SUSPENDED" : "BLE_ACK_TIMEOUT";
        retryOrFail(pkt, errCode);
    }

    private function handleComputerListMessage(d as Dictionary) as Void {
        var activeIdx = 0;
        var aVal = d.get("a");
        if (aVal instanceof Number) {
            activeIdx = aVal as Number;
        }
        var entries = [] as Array<ComputerEntry>;
        var pVal = d.get("p");
        if (pVal instanceof Array) {
            var list = pVal as Array;
            for (var i = 0; i < list.size(); i++) {
                var row = list[i];
                if (row instanceof Array) {
                    var r = row as Array;
                    if (r.size() >= 3 && (r[0] instanceof String) && (r[1] instanceof String)) {
                        var id = r[0] as String;
                        var name = r[1] as String;
                        var online = (r[2] instanceof Number) ? ((r[2] as Number) != 0) : true;
                        var working = (r.size() >= 4 && (r[3] instanceof Number)) ? (r[3] as Number) : 0;
                        var meta = (r.size() >= 5 && (r[4] instanceof String)) ? (r[4] as String) : "";
                        entries.add(new ComputerEntry(id, name, online, working, meta));
                    }
                }
            }
        }
        _listener.onPhoneComputerList(entries, activeIdx);
    }

    private function handleAckMessage(d as Dictionary) as Void {
        var pkt = _inFlight;
        if (pkt == null) {
            return;
        }
        var iVal = d.get("i");
        var ackIdx = (iVal instanceof Number) ? (iVal as Number) : -1;

        if (pkt.kind.equals("b") && ackIdx == -1) {
            _phoneAcked = true;
            if (_txComplete) {
                completeInFlightPacket(pkt);
            }
            return;
        }

        if (pkt.kind.equals("d") && ackIdx >= pkt.seq) {
            _phoneAcked = true;
            if (ackIdx + 1 > _ackedChunks) {
                _ackedChunks = ackIdx + 1;
            }
            _listener.onBleTransferProgress(_sentChunks, _ackedChunks, _nextChunkIndex);
            if (_txComplete) {
                completeInFlightPacket(pkt);
            }
            return;
        }

        if (pkt.kind.equals("e")) {
            _phoneAcked = true;
            if (_txComplete) {
                completeInFlightPacket(pkt);
            }
        }
    }

    private function handleProgressMessage(d as Dictionary) as Void {
        var phVal = d.get("ph");
        var txVal = d.get("tx");
        var phase = (phVal instanceof String) ? (phVal as String) : "stt";
        var text = (txVal instanceof String) ? (txVal as String) : "";
        if (_awaitingReply) {
            startTimeoutTimer(REPLY_TIMEOUT_MS);
        }
        _listener.onPhoneProgress(phase, text);
    }

    private function handleReplyMessage(d as Dictionary) as Void {
        stopTimeoutTimer();
        _awaitingReply = false;
        _activeSessionId = "";

        var agVal = d.get("ag");
        var clVal = d.get("cl");
        var hdVal = d.get("hd");
        var txVal = d.get("tx");
        var trVal = d.get("tr");
        var apVal = d.get("ap");

        var agentName = (agVal instanceof String) ? (agVal as String) : "Desk";
        var agentBrand = (clVal instanceof String) ? (clVal as String) : "desk";
        var heardText = (hdVal instanceof String) ? (hdVal as String) : "";
        var bodyText = (txVal instanceof String) ? (txVal as String) : "";
        var truncated = (trVal instanceof Number) ? ((trVal as Number) != 0) : false;
        var needsApproval = (apVal instanceof Number) ? ((apVal as Number) != 0) : false;

        _listener.onPhoneReply(agentName, agentBrand, heardText, bodyText, truncated, needsApproval);
    }

    private function handleErrorMessage(d as Dictionary) as Void {
        stopTimeoutTimer();
        var cdVal = d.get("cd");
        var txVal = d.get("tx");
        var code = (cdVal instanceof String) ? (cdVal as String) : "PHONE_ERROR";
        var msg = (txVal instanceof String) ? (txVal as String) : "";
        resetTransferState();
        _listener.onPhoneError(code, msg);
    }

    private function enqueue(packet as OutgoingPacket) as Void {
        _queue.add(packet);
        pumpQueue();
    }

    private function pumpQueue() as Void {
        if (_inFlight != null || _queue.size() == 0) {
            return;
        }
        var next = _queue[0];
        if (_queue.size() > 1) {
            _queue = _queue.slice(1, null) as Array<OutgoingPacket>;
        } else {
            _queue = [] as Array<OutgoingPacket>;
        }
        _inFlight = next;
        _txComplete = false;
        _phoneAcked = false;
        _retries = 0;
        transmitPacket(next);
    }

    private function transmitPacket(packet as OutgoingPacket) as Void {
        try {
            var listener = new TxListener(self, packet);
            Communications.transmit(packet.payload, null, listener);
            if (packet.needsPhoneAck) {
                var limit = packet.kind.equals("b") ? HELLO_TIMEOUT_MS : ACK_TIMEOUT_MS;
                startTimeoutTimer(limit);
            }
        } catch (ex instanceof Lang.Exception) {
            System.println("[DeskVoice] transmit exception: " + ex.getErrorMessage());
            retryOrFail(packet, "BLE_SERIALIZE_ERROR");
        }
    }

    private function completeInFlightPacket(packet as OutgoingPacket) as Void {
        stopTimeoutTimer();
        _inFlight = null;
        _txComplete = false;
        _phoneAcked = false;
        _retries = 0;

        if (packet.kind.equals("e")) {
            _awaitingReply = true;
            startTimeoutTimer(REPLY_TIMEOUT_MS);
            _listener.onPhoneProgress("stt", "");
        }
        pumpQueue();
    }

    private function retryOrFail(packet as OutgoingPacket, errCode as String) as Void {
        if (_retries < MAX_RETRIES) {
            _retries++;
            _txComplete = false;
            System.println("[DeskVoice] Retrying packet " + packet.kind + " #" + packet.seq + " (" + _retries + "/" + MAX_RETRIES + ")");
            transmitPacket(packet);
        } else {
            failTransfer(errCode, "Packet " + packet.kind + " failed after retries");
        }
    }

    private function failTransfer(code as String, detail as String) as Void {
        resetTransferState();
        _listener.onPhoneError(code, detail);
    }

    private function resetTransferState() as Void {
        stopTimeoutTimer();
        _queue = [] as Array<OutgoingPacket>;
        _inFlight = null;
        _txComplete = false;
        _phoneAcked = false;
        _retries = 0;
        _activeSessionId = "";
        _nextChunkIndex = 0;
        _ackedChunks = 0;
        _sentChunks = 0;
        _pendingEndMs = -1;
        _awaitingReply = false;
    }

    private function startTimeoutTimer(ms as Number) as Void {
        stopTimeoutTimer();
        _timeoutTimer = new Timer.Timer();
        _timeoutTimer.start(method(:onPacketTimeout), ms, false);
    }

    private function stopTimeoutTimer() as Void {
        if (_timeoutTimer != null) {
            _timeoutTimer.stop();
            _timeoutTimer = null;
        }
    }
}
