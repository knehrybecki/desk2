//! Vision only. Images and recognized text stay in memory.
use super::Ocr;
use base64::{Engine, engine::general_purpose::STANDARD};
use objc2::{AnyThread, rc::autoreleasepool};
use objc2_core_graphics::{CGMainDisplayID, CGPreflightScreenCaptureAccess};
use objc2_foundation::{NSArray, NSData, NSDictionary, NSString};
use objc2_vision::{
    VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
};

fn png_bytes(encoded: &str) -> Result<Vec<u8>, String> {
    let encoded = encoded
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(encoded);
    let png = STANDARD
        .decode(encoded)
        .map_err(|e| format!("Invalid base64: {e}"))?;
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Expected a PNG image".into());
    }
    Ok(png)
}

pub(super) fn recognize(png_base64: Option<&str>) -> Result<Ocr, String> {
    if !objc2::available!(macos = 10.15) {
        return Err("Vision text recognition requires macOS 10.15 or later".into());
    }
    autoreleasepool(|_| {
        let req = VNRecognizeTextRequest::new();
        req.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
        req.setUsesLanguageCorrection(false);
        let mut langs = Vec::new();
        if objc2::available!(macos = 13.0) {
            req.setAutomaticallyDetectsLanguage(false);
            // SAFETY: the initialized request supports this selector on macOS 13+.
            if let Ok(list) = unsafe { req.supportedRecognitionLanguagesAndReturnError() } {
                for lang in list.iter() {
                    let name = lang.to_string();
                    if name.starts_with("pl") || name.starts_with("en") {
                        langs.push(lang);
                    }
                }
            }
        }
        if langs.is_empty() {
            langs.push(NSString::from_str("en-US"));
        }
        req.setRecognitionLanguages(&NSArray::from_retained_slice(&langs));

        let handler = if let Some(encoded) = png_base64 {
            let png = png_bytes(encoded)?;
            VNImageRequestHandler::initWithData_options(
                VNImageRequestHandler::alloc(),
                &NSData::with_bytes(&png),
                &NSDictionary::new(),
            )
        } else {
            if !CGPreflightScreenCaptureAccess() {
                return Err(tr!(
                    "Włącz nagrywanie ekranu dla Desk w ustawieniach prywatności macOS.",
                    "Enable Screen Recording for Desk in macOS Privacy & Security."
                )
                .into());
            }
            // One still image, including on macOS versions predating ScreenCaptureKit.
            #[allow(deprecated)]
            let image = objc2_core_graphics::CGDisplayCreateImage(CGMainDisplayID())
                .ok_or("Cannot capture the main display")?;
            // SAFETY: the image is retained for the call and options is typesafe and empty.
            unsafe {
                VNImageRequestHandler::initWithCGImage_options(
                    VNImageRequestHandler::alloc(),
                    &image,
                    &NSDictionary::new(),
                )
            }
        };
        let requests = NSArray::<VNRequest>::from_slice(&[&req]);
        handler
            .performRequests_error(&requests)
            .map_err(|e| format!("Vision: {e}"))?;
        let mut text = Vec::new();
        let mut confidence = 1_f32;
        if let Some(results) = req.results() {
            for line in results.iter() {
                if let Some(top) = line.topCandidates(1).firstObject() {
                    text.push(top.string().to_string());
                    confidence = confidence.min(top.confidence());
                }
            }
        }
        Ok(Ocr {
            confidence: if text.is_empty() { 0. } else { confidence },
            text: text.join("\n"),
            engine: "vision",
        })
    })
}

#[test]
fn accepts_raw_or_data_url_png_and_rejects_other_formats() {
    for s in ["iVBORw0KGgo=", "data:image/png;base64,iVBORw0KGgo="] {
        assert_eq!(png_bytes(s).unwrap(), b"\x89PNG\r\n\x1a\n");
    }
    assert!(png_bytes("YWJj").is_err());
    assert!(png_bytes("!?").is_err());
}
