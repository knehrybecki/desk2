import Toybox.Application.Storage;
import Toybox.Lang;

//! Reprezentuje pojedynczy komputer z listy zsynchronizowanej z aplikacją Desk na telefonie.
class ComputerEntry {
    public var id as String;
    public var name as String;
    public var online as Boolean;
    public var working as Number;
    public var meta as String;

    public function initialize(
        pcId as String,
        pcName as String,
        isOnline as Boolean,
        workingCount as Number,
        metaText as String
    ) {
        id = pcId;
        name = pcName;
        online = isOnline;
        working = workingCount;
        meta = metaText;
    }
}

//! Centralny stan maszyny stanów aplikacji „Powiedz do Deska”.
class AppState {
    // 6 głównych stanów z zaakceptowanej makiety
    enum ScreenState {
        STATE_READY     = 0,
        STATE_RECORDING = 1,
        STATE_SENDING   = 2,
        STATE_REPLY     = 3,
        STATE_PICKER    = 4,
        STATE_ERROR     = 5
    }

    // Fazy na ekranie Wysyłania
    enum SendPhase {
        PHASE_BLE   = 1,
        PHASE_STT   = 2,
        PHASE_AGENT = 3
    }

    public static const STORAGE_KEY_PCS      as String = "desk.pcs.v1";
    public static const STORAGE_KEY_SELECTED as String = "desk.selPc.v1";
    public static const MAX_RECORD_SECONDS   as Number = 20;
    public static const WAVEFORM_BARS        as Number = 11;

    public var screen as ScreenState = STATE_READY;

    // Lista komputerów z telefonu (pusta lub 1 -> ukrywamy przełącznik)
    public var computers as Array<ComputerEntry> = [] as Array<ComputerEntry>;
    public var selectedIndex as Number = 0;
    public var pickerScroll as Number = 0;
    public var phoneReady as Boolean = false;

    // Stan nagrywania
    public var recordElapsedMs as Number = 0;
    public var recordFormatLabel as String = "Opus 16 kbps";
    public var waveLevels as Array<Number> = [18, 28, 42, 54, 36, 60, 44, 52, 38, 26, 16] as Array<Number>;

    // Stan wysyłania i postępu
    public var sendPhase as SendPhase = PHASE_BLE;
    public var sentChunks as Number = 0;
    public var ackedChunks as Number = 0;
    public var totalChunks as Number = 0;
    public var spinnerAngle as Number = 0;

    // Stan odpowiedzi agenta (NIGDY nie przechowuje akcji zatwierdzania zgody)
    public var replyAgentName as String = "Desk";
    public var replyAgentBrand as String = "desk";
    public var replyHeardText as String = "";
    public var replyBodyText as String = "";
    public var replyTruncated as Boolean = false;
    public var replyNeedsApproval as Boolean = false;

    // Stan błędu
    public var errorCode as String = "BLE_NO_PHONE";
    public var errorTitle as String = "";
    public var errorDesc as String = "";
    public var errorAllowPicker as Boolean = false;

    public function initialize() {
        loadPersistedComputers();
    }

    //! Zwraca aktualnie wybrany komputer lub null, gdy lista jest pusta.
    public function getSelectedComputer() as ComputerEntry? {
        if (computers.size() == 0) {
            return null;
        }
        if (selectedIndex < 0 || selectedIndex >= computers.size()) {
            selectedIndex = 0;
        }
        return computers[selectedIndex];
    }

    //! Czy telefon ma sparowanych więcej niż jeden komputer.
    public function hasMultipleComputers() as Boolean {
        return computers.size() > 1;
    }

    //! Zwraca nazwę wybranego komputera albo domyślny podpis.
    public function getSelectedComputerName() as String {
        var pc = getSelectedComputer();
        if (pc != null) {
            return pc.name;
        }
        return "Desk";
    }

    //! Wybiera komputer po indeksie i zapamiętuje wybór w pamięci zegarka.
    public function selectComputer(index as Number) as Void {
        if (computers.size() == 0) {
            selectedIndex = 0;
            return;
        }
        var count = computers.size();
        selectedIndex = ((index % count) + count) % count;
        var pc = computers[selectedIndex];
        Storage.setValue(STORAGE_KEY_SELECTED, pc.id);
    }

    //! Aktualizuje listę komputerów otrzymaną z telefonu (pakiet "st").
    public function applyComputerList(entries as Array<ComputerEntry>, activeIdx as Number) as Void {
        var prevId = "";
        var cur = getSelectedComputer();
        if (cur != null) {
            prevId = cur.id;
        } else {
            var stored = Storage.getValue(STORAGE_KEY_SELECTED);
            if (stored instanceof String) {
                prevId = stored as String;
            }
        }

        computers = entries;
        phoneReady = true;

        // Zachowaj ręczny wybór użytkownika z zegarka, jeśli nadal istnieje na liście
        var matched = -1;
        if (prevId.length() > 0) {
            for (var i = 0; i < computers.size(); i++) {
                if (computers[i].id.equals(prevId)) {
                    matched = i;
                    break;
                }
            }
        }

        if (matched >= 0) {
            selectedIndex = matched;
        } else if (activeIdx >= 0 && activeIdx < computers.size()) {
            selectedIndex = activeIdx;
        } else {
            selectedIndex = 0;
        }

        persistComputers();
    }

    //! Wpisuje nowy poziom (10..100) do animowanej fali głosu (przesunięcie w lewo).
    public function pushWaveLevel(level as Number) as Void {
        var clamped = level;
        if (clamped < 12) {
            clamped = 12;
        } else if (clamped > 100) {
            clamped = 100;
        }
        for (var i = 0; i < WAVEFORM_BARS - 1; i++) {
            waveLevels[i] = waveLevels[i + 1];
        }
        waveLevels[WAVEFORM_BARS - 1] = clamped;
    }

    //! Resetuje liczniki przed nową sesją nagrywania.
    public function resetForRecording(formatLabel as String) as Void {
        recordElapsedMs = 0;
        recordFormatLabel = formatLabel;
        sentChunks = 0;
        ackedChunks = 0;
        totalChunks = 0;
        sendPhase = PHASE_BLE;
        replyHeardText = "";
        replyBodyText = "";
        replyTruncated = false;
        replyNeedsApproval = false;
        for (var i = 0; i < WAVEFORM_BARS; i++) {
            waveLevels[i] = 16;
        }
        screen = STATE_RECORDING;
    }

    //! Przechodzi w stan błędu z czytelnym kodem i opisem.
    public function setError(
        code as String,
        title as String,
        desc as String,
        allowPicker as Boolean
    ) as Void {
        errorCode = code;
        errorTitle = title;
        errorDesc = desc;
        errorAllowPicker = allowPicker && hasMultipleComputers();
        screen = STATE_ERROR;
    }

    private function persistComputers() as Void {
        var serialized = [] as Array<Dictionary>;
        for (var i = 0; i < computers.size(); i++) {
            var pc = computers[i];
            serialized.add({
                "id" => pc.id,
                "n"  => pc.name,
                "o"  => pc.online ? 1 : 0,
                "w"  => pc.working,
                "m"  => pc.meta
            });
        }
        Storage.setValue(STORAGE_KEY_PCS, serialized);
        var sel = getSelectedComputer();
        if (sel != null) {
            Storage.setValue(STORAGE_KEY_SELECTED, sel.id);
        }
    }

    private function loadPersistedComputers() as Void {
        var raw = Storage.getValue(STORAGE_KEY_PCS);
        if (!(raw instanceof Array)) {
            return;
        }
        var arr = raw as Array;
        var loaded = [] as Array<ComputerEntry>;
        for (var i = 0; i < arr.size(); i++) {
            var item = arr[i];
            if (item instanceof Dictionary) {
                var d = item as Dictionary;
                var id = d.get("id");
                var n = d.get("n");
                var o = d.get("o");
                var w = d.get("w");
                var m = d.get("m");
                if ((id instanceof String) && (n instanceof String)) {
                    var online = (o instanceof Number) ? ((o as Number) != 0) : true;
                    var working = (w instanceof Number) ? (w as Number) : 0;
                    var meta = (m instanceof String) ? (m as String) : "";
                    loaded.add(new ComputerEntry(id as String, n as String, online, working, meta));
                }
            }
        }
        computers = loaded;

        var storedSel = Storage.getValue(STORAGE_KEY_SELECTED);
        if (storedSel instanceof String) {
            var selId = storedSel as String;
            for (var j = 0; j < computers.size(); j++) {
                if (computers[j].id.equals(selId)) {
                    selectedIndex = j;
                    break;
                }
            }
        }
    }
}
