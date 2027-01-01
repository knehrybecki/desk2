import Toybox.Graphics;
import Toybox.Lang;

//! Kolory ról Deska (AMOLED #000000 + paleta Obsydian z docs/UI.md)
//! oraz pomocniki proporcji dla okrągłych ekranów 416 / 454 / 466 px.
module DeskTheme {
    const BG_AMOLED       as Number = 0x000000;
    const SURFACE         as Number = 0x141418;
    const SURFACE_HI      as Number = 0x1D1D23;
    const HAIRLINE        as Number = 0x26262E;
    const HAIRLINE_STRONG as Number = 0x3A3A46;

    const FG              as Number = 0xF2F2F5;
    const FG_MUTED        as Number = 0xB8B8C2;
    const FG_SUBTLE       as Number = 0x9A9AA6;

    const ACCENT          as Number = 0x8EA8CF;
    const ACCENT_BG       as Number = 0x182130;
    const EMERALD         as Number = 0x5CC292;
    const AMBER           as Number = 0xDEB055;
    const AMBER_BG        as Number = 0x2B2314;
    const ROSE            as Number = 0xE5827E;
    const ROSE_BG         as Number = 0x2D191A;
    const VIOLET          as Number = 0xA855F7;

    const CTA_BG          as Number = 0xF2F2F5;
    const CTA_FG          as Number = 0x0A0A0B;

    // Kolory marek agentów zgodne z docs/UI.md („Awatary”)
    const AGENT_CLAUDE      as Number = 0xE89272;
    const AGENT_CODEX       as Number = 0xBCBDC2;
    const AGENT_GEMINI      as Number = 0x7EB4FF;
    const AGENT_ANTIGRAVITY as Number = 0x8DB6F0;
    const AGENT_MISTRAL     as Number = 0xFF9366;
    const AGENT_AMP         as Number = 0x9CBB83;

    //! Zwraca kolor marki agenta na podstawie krótkiego kodu przesłanego z telefonu.
    function resolveAgentColor(brand as String?) as Number {
        if (brand == null) {
            return ACCENT;
        }
        if (brand.equals("claude")) {
            return AGENT_CLAUDE;
        }
        if (brand.equals("gemini")) {
            return AGENT_GEMINI;
        }
        if (brand.equals("antigravity")) {
            return AGENT_ANTIGRAVITY;
        }
        if (brand.equals("mistral")) {
            return AGENT_MISTRAL;
        }
        if (brand.equals("amp")) {
            return AGENT_AMP;
        }
        if (brand.equals("codex") || brand.equals("grok") || brand.equals("cursor")) {
            return AGENT_CODEX;
        }
        return ACCENT;
    }

    //! Przelicza wartość referencyjną dla ekranu 454 px na bieżącą szerokość tarczy (416 / 454 / 466 px).
    function scalePx(refPx as Number, screenSize as Number) as Number {
        return ((refPx * screenSize) / 454).toNumber();
    }
}
