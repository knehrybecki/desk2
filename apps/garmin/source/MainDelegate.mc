import Toybox.Lang;
import Toybox.WatchUi;

//! Obsługa 5 fizycznych przycisków Fenixa (START, BACK, UP, DOWN) oraz dotyku.
//! Zgodna 1:1 z zaakceptowaną makietą (garmin-powiedz-do-deska.html).
class MainDelegate extends WatchUi.BehaviorDelegate {
    private var _app as DeskVoiceApp;
    private var _view as MainView;

    public function initialize(app as DeskVoiceApp, view as MainView) {
        WatchUi.BehaviorDelegate.initialize();
        _app = app;
        _view = view;
    }

    //! Przycisk START / STOP (prawy górny): Mów / Wyślij / Zatwierdź.
    public function onSelect() as Boolean {
        var st = _app.getAppState();
        if (st.screen == AppState.STATE_READY) {
            _app.startDictation();
            return true;
        }
        if (st.screen == AppState.STATE_RECORDING) {
            _app.finishDictation();
            return true;
        }
        if (st.screen == AppState.STATE_REPLY) {
            _app.startDictation();
            return true;
        }
        if (st.screen == AppState.STATE_PICKER) {
            _app.confirmComputerPicker();
            return true;
        }
        if (st.screen == AppState.STATE_ERROR) {
            _app.retryFromError();
            return true;
        }
        return false;
    }

    //! Przycisk BACK (prawy dolny): Anuluj / Wróć do gotowości (z gotowości zamyka aplikację).
    public function onBack() as Boolean {
        var st = _app.getAppState();
        if (st.screen == AppState.STATE_READY) {
            return false; // Pozwól systemowi wyjść z aplikacji
        }
        if (st.screen == AppState.STATE_RECORDING || st.screen == AppState.STATE_SENDING) {
            _app.cancelActiveFlow();
            return true;
        }
        _app.returnToReady();
        return true;
    }

    //! Przycisk UP (lewy środkowy): otwiera wybór komputera lub przesuwa zaznaczenie w górę.
    public function onPreviousPage() as Boolean {
        var st = _app.getAppState();
        if (st.screen == AppState.STATE_READY && st.hasMultipleComputers()) {
            _app.openComputerPicker();
            return true;
        }
        if (st.screen == AppState.STATE_PICKER) {
            _app.movePickerSelection(-1);
            return true;
        }
        return false;
    }

    //! Przycisk DOWN (lewy dolny): otwiera wybór komputera lub przesuwa zaznaczenie w dół.
    public function onNextPage() as Boolean {
        var st = _app.getAppState();
        if (st.screen == AppState.STATE_READY && st.hasMultipleComputers()) {
            _app.openComputerPicker();
            return true;
        }
        if (st.screen == AppState.STATE_PICKER) {
            _app.movePickerSelection(1);
            return true;
        }
        return false;
    }

    //! Obsługa ekranu dotykowego AMOLED.
    public function onTap(clickEvent as WatchUi.ClickEvent) as Boolean {
        var coords = clickEvent.getCoordinates();
        var action = _view.hitTest(coords[0], coords[1]);

        if (action.equals("start_dictate") || action.equals("again")) {
            _app.startDictation();
            return true;
        }
        if (action.equals("open_picker")) {
            _app.openComputerPicker();
            return true;
        }
        if (action.equals("send")) {
            _app.finishDictation();
            return true;
        }
        if (action.equals("cancel")) {
            _app.cancelActiveFlow();
            return true;
        }
        if (action.equals("done")) {
            _app.returnToReady();
            return true;
        }
        if (action.equals("err_retry")) {
            _app.retryFromError();
            return true;
        }
        if (action.equals("err_secondary")) {
            var st = _app.getAppState();
            if (st.errorAllowPicker) {
                _app.openComputerPicker();
            } else {
                _app.returnToReady();
            }
            return true;
        }
        if (action.length() > 5 && (action.substring(0, 5) as String).equals("pick_")) {
            var rowStr = action.substring(5, action.length()) as String;
            var rowNum = rowStr.toNumber();
            if (rowNum != null) {
                _app.pickVisibleRow(rowNum);
                return true;
            }
        }
        return false;
    }
}
