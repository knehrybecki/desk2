import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.WatchUi;

//! Główny widok okrągłego ekranu AMOLED Garmin (416 / 454 / 466 px).
//! Renderuje wszystkie 6 stanów z zaakceptowanej makiety:
//! Gotowość, Nagrywanie, Wysyłanie, Odpowiedź (w tym Czeka na zgodę bez przycisku Zezwól),
//! Wybór komputera oraz Błąd / brak telefonu.
class MainView extends WatchUi.View {
    private var _state as AppState;
    private var _width as Number = 454;
    private var _height as Number = 454;

    public function initialize(appState as AppState) {
        WatchUi.View.initialize();
        _state = appState;
    }

    public function onLayout(dc as Graphics.Dc) as Void {
        _width = dc.getWidth();
        _height = dc.getHeight();
    }

    public function onUpdate(dc as Graphics.Dc) as Void {
        _width = dc.getWidth();
        _height = dc.getHeight();

        if (dc has :setAntiAlias) {
            dc.setAntiAlias(true);
        }

        dc.setColor(DeskTheme.FG, DeskTheme.BG_AMOLED);
        dc.clear();

        if (_state.screen == AppState.STATE_READY) {
            drawReady(dc);
        } else if (_state.screen == AppState.STATE_RECORDING) {
            drawRecording(dc);
        } else if (_state.screen == AppState.STATE_SENDING) {
            drawSending(dc);
        } else if (_state.screen == AppState.STATE_REPLY) {
            drawReply(dc);
        } else if (_state.screen == AppState.STATE_PICKER) {
            drawPicker(dc);
        } else {
            drawError(dc);
        }
    }

    //! Mapuje dotknięcie ekranu (x, y) na semantyczną akcję dopasowaną do geometrii aktywnego stanu.
    public function hitTest(x as Number, y as Number) as String {
        var cx = _width / 2;
        var s = _width;

        if (_state.screen == AppState.STATE_READY) {
            if (_state.hasMultipleComputers() && y >= DeskTheme.scalePx(46, s) && y <= DeskTheme.scalePx(98, s)) {
                return "open_picker";
            }
            var micCy = DeskTheme.scalePx(198, s);
            var micR = DeskTheme.scalePx(66, s);
            var dx = x - cx;
            var dy = y - micCy;
            if ((dx * dx + dy * dy) <= (micR * micR)) {
                return "start_dictate";
            }
            return "none";
        }

        if (_state.screen == AppState.STATE_RECORDING) {
            if (y >= DeskTheme.scalePx(340, s)) {
                return (x < cx) ? "cancel" : "send";
            }
            return "none";
        }

        if (_state.screen == AppState.STATE_SENDING) {
            if (y >= DeskTheme.scalePx(360, s)) {
                return "cancel";
            }
            return "none";
        }

        if (_state.screen == AppState.STATE_REPLY) {
            if (y >= DeskTheme.scalePx(340, s)) {
                return (x < cx) ? "done" : "again";
            }
            return "none";
        }

        if (_state.screen == AppState.STATE_PICKER) {
            var topY = DeskTheme.scalePx(114, s);
            var rowH = DeskTheme.scalePx(68, s);
            if (y >= topY && y < topY + rowH * 3) {
                var rowIdx = (y - topY) / rowH;
                return "pick_" + rowIdx.toString();
            }
            return "none";
        }

        // STATE_ERROR
        if (y >= DeskTheme.scalePx(340, s)) {
            return (x < cx) ? "err_secondary" : "err_retry";
        }
        return "none";
    }

    // -------------------------------------------------------------------------
    // 1. GOTOWOŚĆ (całkowicie nieruchoma — zasada ruchu Deska)
    // -------------------------------------------------------------------------
    private function drawReady(dc as Graphics.Dc) as Void {
        var cx = _width / 2;
        var s = _width;

        drawClockHeader(dc, cx, DeskTheme.scalePx(28, s), true);

        // Pigułka komputera wyłącznie przy 2+ komputerach
        if (_state.hasMultipleComputers()) {
            var pc = _state.getSelectedComputer();
            var pillW = DeskTheme.scalePx(224, s);
            var pillH = DeskTheme.scalePx(34, s);
            var pillX = cx - pillW / 2;
            var pillY = DeskTheme.scalePx(56, s);

            dc.setColor(DeskTheme.SURFACE, DeskTheme.BG_AMOLED);
            dc.fillRoundedRectangle(pillX, pillY, pillW, pillH, pillH / 2);
            dc.setColor(DeskTheme.HAIRLINE_STRONG, DeskTheme.BG_AMOLED);
            dc.setPenWidth(1);
            dc.drawRoundedRectangle(pillX, pillY, pillW, pillH, pillH / 2);

            var dotColor = (pc != null && !pc.online) ? DeskTheme.FG_SUBTLE : DeskTheme.EMERALD;
            dc.setColor(dotColor, DeskTheme.SURFACE);
            dc.fillCircle(pillX + DeskTheme.scalePx(16, s), pillY + pillH / 2, DeskTheme.scalePx(4, s));

            dc.setColor(DeskTheme.FG, Graphics.COLOR_TRANSPARENT);
            dc.drawText(
                cx,
                pillY + pillH / 2,
                Graphics.FONT_XTINY,
                truncateText(_state.getSelectedComputerName(), 16),
                Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
            );
        }

        // Główny cel dotyku: okrągły przycisk mikrofonu (124 px @ 454 px)
        var micCy = DeskTheme.scalePx(198, s);
        var micR = DeskTheme.scalePx(62, s);
        dc.setColor(DeskTheme.ACCENT_BG, DeskTheme.BG_AMOLED);
        dc.fillCircle(cx, micCy, micR);
        dc.setColor(DeskTheme.ACCENT, DeskTheme.BG_AMOLED);
        dc.setPenWidth(2);
        dc.drawCircle(cx, micCy, micR);

        drawMicIcon(dc, cx, micCy - DeskTheme.scalePx(10, s), s);

        dc.setColor(DeskTheme.FG, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            micCy + DeskTheme.scalePx(28, s),
            Graphics.FONT_XTINY,
            loadStr(Rez.Strings.BtnSpeak, "Mów"),
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        // Tytuł i krótka podpowiedź
        dc.setColor(DeskTheme.FG, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(292, s),
            Graphics.FONT_SMALL,
            loadStr(Rez.Strings.ReadyTitle, "Powiedz do Deska"),
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(324, s),
            Graphics.FONT_XTINY,
            loadStr(Rez.Strings.ReadyHint, "Dotknij albo naciśnij START"),
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        var bottomHint = _state.hasMultipleComputers() ? "START Mów · UP Zmień PC" : "START Mów";
        dc.setColor(DeskTheme.FG_MUTED, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(398, s),
            Graphics.FONT_XTINY,
            bottomHint,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );
    }

    // -------------------------------------------------------------------------
    // 2. NAGRYWANIE (fala głosu + licznik czasu + dolna Zorza)
    // -------------------------------------------------------------------------
    private function drawRecording(dc as Graphics.Dc) as Void {
        var cx = _width / 2;
        var s = _width;

        // Subtelny akcentowy łuk u dołu ekranu (Zorza Deska)
        dc.setColor(DeskTheme.ACCENT, DeskTheme.BG_AMOLED);
        dc.setPenWidth(DeskTheme.scalePx(6, s));
        dc.drawArc(cx, _height / 2, (s / 2) - DeskTheme.scalePx(5, s), Graphics.ARC_COUNTER_CLOCKWISE, 230, 310);

        // Pigułka „Słucham”
        var badgeW = DeskTheme.scalePx(116, s);
        var badgeH = DeskTheme.scalePx(28, s);
        var badgeX = cx - badgeW / 2;
        var badgeY = DeskTheme.scalePx(30, s);
        dc.setColor(DeskTheme.ACCENT_BG, DeskTheme.BG_AMOLED);
        dc.fillRoundedRectangle(badgeX, badgeY, badgeW, badgeH, badgeH / 2);
        dc.setColor(DeskTheme.ACCENT, DeskTheme.BG_AMOLED);
        dc.setPenWidth(1);
        dc.drawRoundedRectangle(badgeX, badgeY, badgeW, badgeH, badgeH / 2);
        dc.fillCircle(badgeX + DeskTheme.scalePx(16, s), badgeY + badgeH / 2, DeskTheme.scalePx(4, s));

        dc.setColor(DeskTheme.FG, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx + DeskTheme.scalePx(6, s),
            badgeY + badgeH / 2,
            Graphics.FONT_XTINY,
            loadStr(Rez.Strings.ListeningBadge, "Słucham"),
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(76, s),
            Graphics.FONT_XTINY,
            truncateText(_state.getSelectedComputerName(), 20),
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        // Czas nagrywania (0:07)
        var sec = _state.recordElapsedMs / 1000;
        dc.setColor(DeskTheme.FG, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(134, s),
            Graphics.FONT_NUMBER_MILD,
            formatSeconds(sec),
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        // 11 słupków fali głosu napędzanych próbkami z mikrofonu
        var barCount = AppState.WAVEFORM_BARS;
        var barW = DeskTheme.scalePx(7, s);
        var barGap = DeskTheme.scalePx(8, s);
        var totalW = barCount * barW + (barCount - 1) * barGap;
        var startX = cx - totalW / 2;
        var waveCy = DeskTheme.scalePx(218, s);
        var maxBarH = DeskTheme.scalePx(76, s);

        dc.setColor(DeskTheme.ACCENT, DeskTheme.BG_AMOLED);
        for (var i = 0; i < barCount; i++) {
            var lvl = _state.waveLevels[i];
            var h = (maxBarH * lvl) / 100;
            if (h < DeskTheme.scalePx(10, s)) {
                h = DeskTheme.scalePx(10, s);
            }
            var bx = startX + i * (barW + barGap);
            dc.fillRoundedRectangle(bx, waveCy - h / 2, barW, h, barW / 2);
        }

        // Format i limit 20 s
        dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(286, s),
            Graphics.FONT_XTINY,
            _state.recordFormatLabel + " · maks. 0:20",
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        // Dolne przyciski: Anuluj / Wyślij
        drawBottomActionPair(
            dc,
            loadStr(Rez.Strings.BtnCancel, "Anuluj"),
            loadStr(Rez.Strings.BtnSend, "Wyślij")
        );
    }

    // -------------------------------------------------------------------------
    // 3. WYSYŁANIE / PRZETWARZANIE (spinner .se-state + 3 kroki)
    // -------------------------------------------------------------------------
    private function drawSending(dc as Graphics.Dc) as Void {
        var cx = _width / 2;
        var s = _width;

        // Dolny fioletowy łuk (światło „Desk myśli”)
        dc.setColor(DeskTheme.VIOLET, DeskTheme.BG_AMOLED);
        dc.setPenWidth(DeskTheme.scalePx(5, s));
        dc.drawArc(cx, _height / 2, (s / 2) - DeskTheme.scalePx(5, s), Graphics.ARC_COUNTER_CLOCKWISE, 235, 305);

        drawClockHeader(dc, cx, DeskTheme.scalePx(28, s), false);
        dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(58, s),
            Graphics.FONT_XTINY,
            truncateText(_state.getSelectedComputerName(), 20),
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        // Kręcące się otwarte kółko stanu (.se-state)
        var spinCy = DeskTheme.scalePx(118, s);
        var spinOuterR = DeskTheme.scalePx(28, s);
        dc.setColor(DeskTheme.SURFACE, DeskTheme.BG_AMOLED);
        dc.fillCircle(cx, spinCy, spinOuterR);
        dc.setColor(DeskTheme.HAIRLINE_STRONG, DeskTheme.BG_AMOLED);
        dc.setPenWidth(1);
        dc.drawCircle(cx, spinCy, spinOuterR);

        var arcColor = (_state.sendPhase == AppState.PHASE_AGENT) ? DeskTheme.VIOLET : DeskTheme.ACCENT;
        dc.setColor(arcColor, DeskTheme.SURFACE);
        dc.setPenWidth(DeskTheme.scalePx(3, s));
        var startDeg = _state.spinnerAngle % 360;
        var endDeg = (startDeg + 250) % 360;
        dc.drawArc(cx, spinCy, DeskTheme.scalePx(14, s), Graphics.ARC_COUNTER_CLOCKWISE, startDeg, endDeg);

        // Tytuł bieżącej fazy
        var phaseTitle = loadStr(Rez.Strings.SendPhaseBle, "Wysyłam do telefonu…");
        if (_state.sendPhase == AppState.PHASE_STT) {
            phaseTitle = loadStr(Rez.Strings.SendPhaseStt, "Rozpoznaję mowę…");
        } else if (_state.sendPhase == AppState.PHASE_AGENT) {
            phaseTitle = loadStr(Rez.Strings.SendPhaseAgent, "Agent odpowiada…");
        }
        dc.setColor(DeskTheme.FG, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(174, s),
            Graphics.FONT_SMALL,
            phaseTitle,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        // Karta 3 kroków (Tafla)
        var cardW = DeskTheme.scalePx(308, s);
        var cardH = DeskTheme.scalePx(124, s);
        var cardX = cx - cardW / 2;
        var cardY = DeskTheme.scalePx(204, s);
        dc.setColor(DeskTheme.SURFACE, DeskTheme.BG_AMOLED);
        dc.fillRoundedRectangle(cardX, cardY, cardW, cardH, DeskTheme.scalePx(12, s));
        dc.setColor(DeskTheme.HAIRLINE, DeskTheme.BG_AMOLED);
        dc.setPenWidth(1);
        dc.drawRoundedRectangle(cardX, cardY, cardW, cardH, DeskTheme.scalePx(12, s));

        var bleMeta = "OK";
        if (_state.sendPhase == AppState.PHASE_BLE) {
            var tot = (_state.totalChunks > 0) ? _state.totalChunks : 1;
            bleMeta = _state.ackedChunks.toString() + "/" + tot.toString();
        }
        var sttMeta = "—";
        if (_state.sendPhase == AppState.PHASE_STT) {
            sttMeta = "…";
        } else if (_state.sendPhase == AppState.PHASE_AGENT) {
            sttMeta = "OK";
        }
        var agMeta = (_state.sendPhase == AppState.PHASE_AGENT) ? "…" : "—";

        var phaseNum = _state.sendPhase as Number;
        drawStepRow(dc, cardX, cardY + DeskTheme.scalePx(24, s), cardW,
            loadStr(Rez.Strings.StepBleLabel, "Przesył przez telefon"), bleMeta,
            phaseNum > (AppState.PHASE_BLE as Number), _state.sendPhase == AppState.PHASE_BLE, DeskTheme.ACCENT);
        drawStepRow(dc, cardX, cardY + DeskTheme.scalePx(62, s), cardW,
            loadStr(Rez.Strings.StepSttLabel, "Rozpoznawanie mowy"), sttMeta,
            phaseNum > (AppState.PHASE_STT as Number), _state.sendPhase == AppState.PHASE_STT, DeskTheme.ACCENT);
        drawStepRow(dc, cardX, cardY + DeskTheme.scalePx(100, s), cardW,
            loadStr(Rez.Strings.StepAgentLabel, "Odpowiedź agenta"), agMeta,
            false, _state.sendPhase == AppState.PHASE_AGENT, DeskTheme.VIOLET);

        dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(394, s),
            Graphics.FONT_XTINY,
            "BACK Anuluj",
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );
    }

    // -------------------------------------------------------------------------
    // 4. ODPOWIEDŹ AGENTA (w tym wariant Czeka na zgodę BEZ przycisku Zezwól)
    // -------------------------------------------------------------------------
    private function drawReply(dc as Graphics.Dc) as Void {
        var cx = _width / 2;
        var s = _width;

        var brandColor = _state.replyNeedsApproval
            ? DeskTheme.AMBER
            : DeskTheme.resolveAgentColor(_state.replyAgentBrand);

        // Górna lampa (kolor marki albo bursztynowa Latarnia dla zgody)
        dc.setColor(brandColor, DeskTheme.BG_AMOLED);
        dc.setPenWidth(DeskTheme.scalePx(6, s));
        dc.drawArc(cx, _height / 2, (s / 2) - DeskTheme.scalePx(5, s), Graphics.ARC_COUNTER_CLOCKWISE, 50, 130);

        // Nagłówek agenta z pigułką Stworka
        var headY = DeskTheme.scalePx(42, s);
        var badgeR = DeskTheme.scalePx(11, s);
        var nameW = dc.getTextWidthInPixels(_state.replyAgentName, Graphics.FONT_SMALL);
        var badgeX = cx - (nameW / 2) - DeskTheme.scalePx(18, s);
        dc.setColor(brandColor, DeskTheme.BG_AMOLED);
        dc.fillCircle(badgeX, headY, badgeR);
        // Oczka Stworka (prosty dwukropkowy znak przy małym rozmiarze)
        dc.setColor(DeskTheme.SURFACE, brandColor);
        dc.fillCircle(badgeX - DeskTheme.scalePx(3, s), headY, DeskTheme.scalePx(2, s));
        dc.fillCircle(badgeX + DeskTheme.scalePx(3, s), headY, DeskTheme.scalePx(2, s));

        dc.setColor(DeskTheme.FG, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx + DeskTheme.scalePx(8, s),
            headY,
            Graphics.FONT_SMALL,
            _state.replyAgentName,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        var subPc = _state.hasMultipleComputers()
            ? (_state.getSelectedComputerName() + " · " + loadStr(Rez.Strings.VoiceTalksLabel, "Rozmowy głosowe"))
            : loadStr(Rez.Strings.VoiceTalksLabel, "Rozmowy głosowe");
        dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(74, s),
            Graphics.FONT_XTINY,
            truncateText(subPc, 28),
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        // Karta treści odpowiedzi
        var cardW = DeskTheme.scalePx(318, s);
        var cardH = DeskTheme.scalePx(214, s);
        var cardX = cx - cardW / 2;
        var cardY = DeskTheme.scalePx(98, s);

        dc.setColor(_state.replyNeedsApproval ? DeskTheme.AMBER_BG : DeskTheme.SURFACE, DeskTheme.BG_AMOLED);
        dc.fillRoundedRectangle(cardX, cardY, cardW, cardH, DeskTheme.scalePx(16, s));
        dc.setColor(_state.replyNeedsApproval ? DeskTheme.AMBER : DeskTheme.HAIRLINE_STRONG, DeskTheme.BG_AMOLED);
        dc.setPenWidth(1);
        dc.drawRoundedRectangle(cardX, cardY, cardW, cardH, DeskTheme.scalePx(16, s));

        var innerX = cardX + DeskTheme.scalePx(16, s);
        var innerW = cardW - DeskTheme.scalePx(32, s);
        var curY = cardY + DeskTheme.scalePx(14, s);

        if (_state.replyHeardText.length() > 0) {
            dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
            dc.drawText(
                innerX,
                curY,
                Graphics.FONT_XTINY,
                "„" + truncateText(_state.replyHeardText, 24) + "”",
                Graphics.TEXT_JUSTIFY_LEFT
            );
            curY += DeskTheme.scalePx(28, s);
        }

        dc.setColor(DeskTheme.FG, Graphics.COLOR_TRANSPARENT);
        var maxLines = (_state.replyNeedsApproval || _state.replyTruncated) ? 4 : 5;
        drawWrappedText(dc, _state.replyBodyText, innerX, curY, innerW, Graphics.FONT_TINY, maxLines);

        if (_state.replyNeedsApproval) {
            dc.setColor(DeskTheme.AMBER, Graphics.COLOR_TRANSPARENT);
            dc.drawText(
                innerX,
                cardY + cardH - DeskTheme.scalePx(28, s),
                Graphics.FONT_XTINY,
                truncateText("! " + loadStr(Rez.Strings.ApprovalNote, "Otwórz w telefonie"), 28),
                Graphics.TEXT_JUSTIFY_LEFT
            );
        } else if (_state.replyTruncated) {
            dc.setColor(DeskTheme.FG_MUTED, Graphics.COLOR_TRANSPARENT);
            dc.drawText(
                innerX,
                cardY + cardH - DeskTheme.scalePx(28, s),
                Graphics.FONT_XTINY,
                truncateText(loadStr(Rez.Strings.TruncatedNote, "Pełna odpowiedź w telefonie"), 28),
                Graphics.TEXT_JUSTIFY_LEFT
            );
        }

        // Wyłącznie bezpieczne akcje: Gotowe / Mów dalej (NIGDY Zezwól na zegarku)
        drawBottomActionPair(
            dc,
            loadStr(Rez.Strings.BtnDone, "Gotowe"),
            loadStr(Rez.Strings.BtnAgain, "Mów dalej")
        );
    }

    // -------------------------------------------------------------------------
    // 5. WYBÓR KOMPUTERA (lista z telefonu + UP/DOWN/START)
    // -------------------------------------------------------------------------
    private function drawPicker(dc as Graphics.Dc) as Void {
        var cx = _width / 2;
        var s = _width;

        drawClockHeader(dc, cx, DeskTheme.scalePx(28, s), false);
        dc.setColor(DeskTheme.FG, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(68, s),
            Graphics.FONT_SMALL,
            loadStr(Rez.Strings.PickerTitle, "Wybierz komputer"),
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        var count = _state.computers.size();
        var visible = (count < 3) ? count : 3;
        var startIdx = _state.pickerScroll;
        if (startIdx > count - visible) {
            startIdx = (count - visible > 0) ? (count - visible) : 0;
        }

        var rowW = DeskTheme.scalePx(316, s);
        var rowH = DeskTheme.scalePx(60, s);
        var rowGap = DeskTheme.scalePx(8, s);
        var rowX = cx - rowW / 2;
        var topY = DeskTheme.scalePx(114, s);

        for (var i = 0; i < visible; i++) {
            var idx = startIdx + i;
            var pc = _state.computers[idx];
            var selected = (idx == _state.selectedIndex);
            var ry = topY + i * (rowH + rowGap);

            dc.setColor(selected ? DeskTheme.SURFACE_HI : DeskTheme.SURFACE, DeskTheme.BG_AMOLED);
            dc.fillRoundedRectangle(rowX, ry, rowW, rowH, DeskTheme.scalePx(12, s));
            dc.setColor(selected ? DeskTheme.ACCENT : DeskTheme.HAIRLINE, DeskTheme.BG_AMOLED);
            dc.setPenWidth(selected ? 2 : 1);
            dc.drawRoundedRectangle(rowX, ry, rowW, rowH, DeskTheme.scalePx(12, s));

            var dotColor = pc.online ? DeskTheme.EMERALD : DeskTheme.FG_SUBTLE;
            dc.setColor(dotColor, selected ? DeskTheme.SURFACE_HI : DeskTheme.SURFACE);
            dc.fillCircle(rowX + DeskTheme.scalePx(18, s), ry + rowH / 2, DeskTheme.scalePx(5, s));

            dc.setColor(pc.online ? DeskTheme.FG : DeskTheme.FG_MUTED, Graphics.COLOR_TRANSPARENT);
            dc.drawText(
                rowX + DeskTheme.scalePx(34, s),
                ry + DeskTheme.scalePx(10, s),
                Graphics.FONT_TINY,
                truncateText(pc.name, 18),
                Graphics.TEXT_JUSTIFY_LEFT
            );

            var meta = pc.meta;
            if (meta.length() == 0) {
                if (!pc.online) {
                    meta = "Nie odpowiada";
                } else if (pc.working > 0) {
                    meta = "Połączony · " + pc.working.toString() + " pracuje";
                } else {
                    meta = "Połączony · gotowy";
                }
            }
            dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
            dc.drawText(
                rowX + DeskTheme.scalePx(34, s),
                ry + DeskTheme.scalePx(34, s),
                Graphics.FONT_XTINY,
                truncateText(meta, 24),
                Graphics.TEXT_JUSTIFY_LEFT
            );

            if (selected) {
                drawCheckmark(dc, rowX + rowW - DeskTheme.scalePx(24, s), ry + rowH / 2, s);
            }
        }

        dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(398, s),
            Graphics.FONT_XTINY,
            "UP/DOWN Wybierz · START OK",
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );
    }

    // -------------------------------------------------------------------------
    // 6. BŁĄD / BRAK TELEFONU / iOS UŚPIONY (róż + krzyżyk, nieruchomy)
    // -------------------------------------------------------------------------
    private function drawError(dc as Graphics.Dc) as Void {
        var cx = _width / 2;
        var s = _width;

        // Górna różowa lampa błędu
        dc.setColor(DeskTheme.ROSE, DeskTheme.BG_AMOLED);
        dc.setPenWidth(DeskTheme.scalePx(6, s));
        dc.drawArc(cx, _height / 2, (s / 2) - DeskTheme.scalePx(5, s), Graphics.ARC_COUNTER_CLOCKWISE, 50, 130);

        drawClockHeader(dc, cx, DeskTheme.scalePx(28, s), false);
        dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(58, s),
            Graphics.FONT_XTINY,
            truncateText(_state.getSelectedComputerName(), 20),
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        // Nieruchomy znak błędu (krzyżyk w kółku --rose, nigdy sam kolor)
        var iconCy = DeskTheme.scalePx(120, s);
        var iconR = DeskTheme.scalePx(28, s);
        dc.setColor(DeskTheme.ROSE_BG, DeskTheme.BG_AMOLED);
        dc.fillCircle(cx, iconCy, iconR);
        dc.setColor(DeskTheme.ROSE, DeskTheme.BG_AMOLED);
        dc.setPenWidth(2);
        dc.drawCircle(cx, iconCy, iconR);
        var xOff = DeskTheme.scalePx(10, s);
        dc.setPenWidth(DeskTheme.scalePx(3, s));
        dc.drawLine(cx - xOff, iconCy - xOff, cx + xOff, iconCy + xOff);
        dc.drawLine(cx + xOff, iconCy - xOff, cx - xOff, iconCy + xOff);

        // Tytuł i opis błędu
        dc.setColor(DeskTheme.FG, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(176, s),
            Graphics.FONT_SMALL,
            truncateText(_state.errorTitle, 24),
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        dc.setColor(DeskTheme.FG_MUTED, Graphics.COLOR_TRANSPARENT);
        drawWrappedText(
            dc,
            _state.errorDesc,
            cx - DeskTheme.scalePx(140, s),
            DeskTheme.scalePx(204, s),
            DeskTheme.scalePx(280, s),
            Graphics.FONT_XTINY,
            3
        );

        // Techniczny kod błędu w pigułce
        var codeW = DeskTheme.scalePx(188, s);
        var codeH = DeskTheme.scalePx(24, s);
        dc.setColor(DeskTheme.SURFACE, DeskTheme.BG_AMOLED);
        dc.fillRoundedRectangle(cx - codeW / 2, DeskTheme.scalePx(294, s), codeW, codeH, DeskTheme.scalePx(6, s));
        dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            DeskTheme.scalePx(306, s),
            Graphics.FONT_XTINY,
            _state.errorCode,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        var secondaryLabel = _state.errorAllowPicker
            ? loadStr(Rez.Strings.BtnComputers, "Komputery")
            : loadStr(Rez.Strings.BtnDone, "Gotowe");
        drawBottomActionPair(
            dc,
            secondaryLabel,
            loadStr(Rez.Strings.BtnRetry, "Ponów")
        );
    }

    // -------------------------------------------------------------------------
    // Pomocniki rysowania
    // -------------------------------------------------------------------------
    private function drawClockHeader(dc as Graphics.Dc, cx as Number, y as Number, withMark as Boolean) as Void {
        var now = System.getClockTime();
        var hh = now.hour.format("%02d");
        var mm = now.min.format("%02d");
        var timeStr = hh + ":" + mm;
        var s = _width;

        if (withMark) {
            var markX = cx - DeskTheme.scalePx(34, s);
            var markY = y - DeskTheme.scalePx(6, s);
            dc.setColor(DeskTheme.FG, DeskTheme.BG_AMOLED);
            dc.fillRectangle(markX, markY, DeskTheme.scalePx(4, s), DeskTheme.scalePx(12, s));
            dc.setColor(DeskTheme.ACCENT, DeskTheme.BG_AMOLED);
            dc.fillRectangle(markX + DeskTheme.scalePx(6, s), markY, DeskTheme.scalePx(6, s), DeskTheme.scalePx(5, s));
            dc.setColor(DeskTheme.FG_SUBTLE, DeskTheme.BG_AMOLED);
            dc.fillRectangle(markX + DeskTheme.scalePx(6, s), markY + DeskTheme.scalePx(7, s), DeskTheme.scalePx(6, s), DeskTheme.scalePx(5, s));
        }

        dc.setColor(DeskTheme.FG_SUBTLE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            withMark ? (cx + DeskTheme.scalePx(10, s)) : cx,
            y,
            Graphics.FONT_XTINY,
            timeStr,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );
    }

    private function drawMicIcon(dc as Graphics.Dc, cx as Number, cy as Number, s as Number) as Void {
        var capW = DeskTheme.scalePx(14, s);
        var capH = DeskTheme.scalePx(24, s);
        dc.setColor(DeskTheme.FG, Graphics.COLOR_TRANSPARENT);
        dc.setPenWidth(DeskTheme.scalePx(2, s));
        dc.drawRoundedRectangle(cx - capW / 2, cy - capH / 2 - DeskTheme.scalePx(4, s), capW, capH, capW / 2);
        dc.drawArc(cx, cy - DeskTheme.scalePx(2, s), DeskTheme.scalePx(14, s), Graphics.ARC_COUNTER_CLOCKWISE, 180, 360);
        dc.drawLine(cx, cy + DeskTheme.scalePx(12, s), cx, cy + DeskTheme.scalePx(20, s));
        dc.drawLine(cx - DeskTheme.scalePx(8, s), cy + DeskTheme.scalePx(20, s), cx + DeskTheme.scalePx(8, s), cy + DeskTheme.scalePx(20, s));
    }

    private function drawStepRow(
        dc as Graphics.Dc,
        cardX as Number,
        y as Number,
        cardW as Number,
        label as String,
        meta as String,
        isDone as Boolean,
        isActive as Boolean,
        activeColor as Number
    ) as Void {
        var s = _width;
        var dotColor = isDone ? DeskTheme.EMERALD : (isActive ? activeColor : DeskTheme.FG_SUBTLE);
        dc.setColor(dotColor, DeskTheme.SURFACE);
        dc.fillCircle(cardX + DeskTheme.scalePx(18, s), y, DeskTheme.scalePx(4, s));

        dc.setColor(isActive ? DeskTheme.FG : (isDone ? DeskTheme.FG_MUTED : DeskTheme.FG_SUBTLE), Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cardX + DeskTheme.scalePx(32, s),
            y,
            Graphics.FONT_XTINY,
            label,
            Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER
        );

        dc.drawText(
            cardX + cardW - DeskTheme.scalePx(14, s),
            y,
            Graphics.FONT_XTINY,
            meta,
            Graphics.TEXT_JUSTIFY_RIGHT | Graphics.TEXT_JUSTIFY_VCENTER
        );
    }

    private function drawBottomActionPair(dc as Graphics.Dc, leftLabel as String, rightLabel as String) as Void {
        var cx = _width / 2;
        var s = _width;
        var btnW = DeskTheme.scalePx(124, s);
        var btnH = DeskTheme.scalePx(46, s);
        var gap = DeskTheme.scalePx(12, s);
        var btnY = DeskTheme.scalePx(352, s);

        var leftX = cx - gap / 2 - btnW;
        var rightX = cx + gap / 2;

        // Lewy cichy przycisk (drugorzędny)
        dc.setColor(DeskTheme.SURFACE, DeskTheme.BG_AMOLED);
        dc.fillRoundedRectangle(leftX, btnY, btnW, btnH, btnH / 2);
        dc.setColor(DeskTheme.HAIRLINE_STRONG, DeskTheme.BG_AMOLED);
        dc.setPenWidth(1);
        dc.drawRoundedRectangle(leftX, btnY, btnW, btnH, btnH / 2);
        dc.setColor(DeskTheme.FG_MUTED, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            leftX + btnW / 2,
            btnY + btnH / 2,
            Graphics.FONT_XTINY,
            leftLabel,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        // Prawy główny przycisk (CTA Deska)
        dc.setColor(DeskTheme.CTA_BG, DeskTheme.BG_AMOLED);
        dc.fillRoundedRectangle(rightX, btnY, btnW, btnH, btnH / 2);
        dc.setColor(DeskTheme.CTA_FG, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            rightX + btnW / 2,
            btnY + btnH / 2,
            Graphics.FONT_XTINY,
            rightLabel,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );
    }

    private function drawCheckmark(dc as Graphics.Dc, cx as Number, cy as Number, s as Number) as Void {
        dc.setColor(DeskTheme.ACCENT, Graphics.COLOR_TRANSPARENT);
        dc.setPenWidth(DeskTheme.scalePx(3, s));
        dc.drawLine(cx - DeskTheme.scalePx(6, s), cy, cx - DeskTheme.scalePx(1, s), cy + DeskTheme.scalePx(5, s));
        dc.drawLine(cx - DeskTheme.scalePx(1, s), cy + DeskTheme.scalePx(5, s), cx + DeskTheme.scalePx(7, s), cy - DeskTheme.scalePx(5, s));
    }

    //! Łamie tekst po słowach w bezpiecznym prostokącie (z wielokropkiem na końcu, gdy tekst przekracza limit wierszy).
    private function drawWrappedText(
        dc as Graphics.Dc,
        text as String,
        x as Number,
        y as Number,
        maxWidth as Number,
        font as Graphics.FontType,
        maxLines as Number
    ) as Void {
        if (text.length() == 0 || maxLines <= 0) {
            return;
        }
        var lineH = dc.getFontHeight(font);
        var words = splitSpaces(text);
        var line = "";
        var lineIdx = 0;

        for (var i = 0; i < words.size(); i++) {
            var word = words[i];
            var candidate = (line.length() == 0) ? word : (line + " " + word);
            if (dc.getTextWidthInPixels(candidate, font) <= maxWidth) {
                line = candidate;
            } else {
                if (lineIdx == maxLines - 1) {
                    dc.drawText(x, y + lineIdx * lineH, font, fitEllipsis(dc, line + " " + word, maxWidth, font), Graphics.TEXT_JUSTIFY_LEFT);
                    return;
                }
                if (line.length() > 0) {
                    dc.drawText(x, y + lineIdx * lineH, font, line, Graphics.TEXT_JUSTIFY_LEFT);
                    lineIdx++;
                }
                line = word;
            }
        }
        if (line.length() > 0 && lineIdx < maxLines) {
            dc.drawText(x, y + lineIdx * lineH, font, line, Graphics.TEXT_JUSTIFY_LEFT);
        }
    }

    private function splitSpaces(text as String) as Array<String> {
        var result = [] as Array<String>;
        var cur = "";
        var chars = text.toCharArray();
        for (var i = 0; i < chars.size(); i++) {
            var ch = chars[i];
            if (ch == ' ' || ch == '\n' || ch == '\t') {
                if (cur.length() > 0) {
                    result.add(cur);
                    cur = "";
                }
            } else {
                cur += ch.toString();
            }
        }
        if (cur.length() > 0) {
            result.add(cur);
        }
        return result;
    }

    private function fitEllipsis(dc as Graphics.Dc, text as String, maxWidth as Number, font as Graphics.FontType) as String {
        var s = text;
        while (s.length() > 1 && dc.getTextWidthInPixels(s + "…", font) > maxWidth) {
            s = s.substring(0, s.length() - 1) as String;
        }
        return s + "…";
    }

    private function truncateText(text as String, maxChars as Number) as String {
        if (text.length() <= maxChars) {
            return text;
        }
        return (text.substring(0, maxChars - 1) as String) + "…";
    }

    private function formatSeconds(totalSeconds as Number) as String {
        var m = totalSeconds / 60;
        var s = totalSeconds % 60;
        return m.toString() + ":" + s.format("%02d");
    }

    private function loadStr(resId as ResourceId, fallback as String) as String {
        var val = WatchUi.loadResource(resId);
        if (val instanceof String) {
            return val as String;
        }
        return fallback;
    }
}
