//! Deterministic variant matrices without AI:
//! sizes (desktop, and phone or the smallest window), themes (light, dark), languages (pl, en, ...),
//! and data modes (normal, empty, error, long).

use crate::types::{FrontDataMode, FrontProject, FrontSize, VariantSpec};
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VariantPreset {
    /// Single default desktop variant (fastest incremental check).
    Single,
    /// Smart covering set: hits every size, theme, language, and all 4 data modes
    /// (normal, empty, error, long) without full Cartesian blowup.
    Usual,
    /// Full Cartesian product of sizes x themes x languages x data modes.
    Full,
    /// Data-modes sweep on desktop (normal, empty, error, long).
    DataOnly,
}

impl VariantPreset {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s.trim().to_ascii_lowercase().as_str() {
            "single" | "one" | "fast" => Ok(Self::Single),
            "usual" | "smart" | "default" => Ok(Self::Usual),
            "full" | "all" => Ok(Self::Full),
            "data" | "data-only" => Ok(Self::DataOnly),
            other => Err(format!(
                "Unknown variant preset `{other}` (expected: single, usual, full, data)"
            )),
        }
    }
}

/// Expand a `FrontProject`'s recognized sizes/themes/languages/dataModes into concrete variants.
pub fn build_variants(project: &FrontProject, preset: VariantPreset) -> Vec<VariantSpec> {
    let sizes = if project.sizes.is_empty() {
        vec![FrontSize::Desktop, FrontSize::Phone]
    } else {
        project.sizes.clone()
    };
    let themes = if project.themes.is_empty() {
        vec!["light".to_string()]
    } else {
        project.themes.clone()
    };
    let langs = if project.languages.is_empty() {
        vec!["en".to_string()]
    } else {
        project.languages.clone()
    };
    let data_modes = if project.data_modes.is_empty() {
        FrontDataMode::all()
    } else {
        project.data_modes.clone()
    };

    let primary_size = sizes[0];
    let primary_theme = themes[0].clone();
    let primary_lang = langs[0].clone();

    let mut raw = Vec::new();
    match preset {
        VariantPreset::Single => {
            raw.push(VariantSpec {
                size: primary_size,
                theme: primary_theme,
                language: primary_lang,
                data: FrontDataMode::Normal,
            });
        }
        VariantPreset::DataOnly => {
            for mode in data_modes {
                raw.push(VariantSpec {
                    size: primary_size,
                    theme: primary_theme.clone(),
                    language: primary_lang.clone(),
                    data: mode,
                });
            }
        }
        VariantPreset::Usual => {
            // 1. Primary baseline (desktop, theme[0], lang[0], normal)
            raw.push(VariantSpec {
                size: primary_size,
                theme: primary_theme.clone(),
                language: primary_lang.clone(),
                data: FrontDataMode::Normal,
            });
            // 2. Every other size (e.g. phone), pairing with secondary theme/lang when present
            let alt_theme = themes.last().cloned().unwrap_or_else(|| primary_theme.clone());
            let alt_lang = langs.last().cloned().unwrap_or_else(|| primary_lang.clone());
            for &sz in sizes.iter().skip(1) {
                raw.push(VariantSpec {
                    size: sz,
                    theme: alt_theme.clone(),
                    language: alt_lang.clone(),
                    data: FrontDataMode::Normal,
                });
            }
            // 3. Every additional theme on primary size
            for th in themes.iter().skip(1) {
                raw.push(VariantSpec {
                    size: primary_size,
                    theme: th.clone(),
                    language: primary_lang.clone(),
                    data: FrontDataMode::Normal,
                });
            }
            // 4. Every additional language on primary size
            for lg in langs.iter().skip(1) {
                raw.push(VariantSpec {
                    size: primary_size,
                    theme: primary_theme.clone(),
                    language: lg.clone(),
                    data: FrontDataMode::Normal,
                });
            }
            // 5. Non-normal data modes: empty & error on primary size, long text on the smallest size
            let stress_size = sizes
                .iter()
                .copied()
                .find(|s| matches!(s, FrontSize::Phone | FrontSize::Window))
                .unwrap_or(primary_size);
            for mode in data_modes {
                if mode == FrontDataMode::Normal {
                    continue;
                }
                raw.push(VariantSpec {
                    size: if mode == FrontDataMode::Long {
                        stress_size
                    } else {
                        primary_size
                    },
                    theme: primary_theme.clone(),
                    language: primary_lang.clone(),
                    data: mode,
                });
            }
        }
        VariantPreset::Full => {
            for &sz in &sizes {
                for th in &themes {
                    for lg in &langs {
                        for &mode in &data_modes {
                            raw.push(VariantSpec {
                                size: sz,
                                theme: th.clone(),
                                language: lg.clone(),
                                data: mode,
                            });
                        }
                    }
                }
            }
        }
    }

    // Deduplicate while preserving order so transitions minimize viewport/theme thrash.
    let mut seen = HashSet::new();
    raw.into_iter()
        .filter(|v| seen.insert(v.clone()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_project() -> FrontProject {
        FrontProject {
            root: "/repo".into(),
            dir: "".into(),
            label: "React + Vite".into(),
            start: "pnpm dev".into(),
            screens: 4,
            sizes: vec![FrontSize::Desktop, FrontSize::Phone],
            themes: vec!["light".into(), "dark".into()],
            languages: vec!["pl".into(), "en".into()],
            data_modes: FrontDataMode::all(),
            allowed: true,
        }
    }

    #[test]
    fn usual_preset_covers_all_dimensions_compactly() {
        let vars = build_variants(&sample_project(), VariantPreset::Usual);
        assert_eq!(vars.len(), 7);
        assert!(vars.iter().any(|v| v.size == FrontSize::Desktop));
        assert!(vars.iter().any(|v| v.size == FrontSize::Phone));
        assert!(vars.iter().any(|v| v.theme == "light"));
        assert!(vars.iter().any(|v| v.theme == "dark"));
        assert!(vars.iter().any(|v| v.language == "pl"));
        assert!(vars.iter().any(|v| v.language == "en"));
        assert!(vars.iter().any(|v| v.data == FrontDataMode::Normal));
        assert!(vars.iter().any(|v| v.data == FrontDataMode::Empty));
        assert!(vars.iter().any(|v| v.data == FrontDataMode::Error));
        assert!(vars.iter().any(|v| v.data == FrontDataMode::Long));
    }

    #[test]
    fn full_preset_generates_cartesian_product() {
        let vars = build_variants(&sample_project(), VariantPreset::Full);
        assert_eq!(vars.len(), 2 * 2 * 2 * 4);
    }
}
