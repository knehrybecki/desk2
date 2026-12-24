//! A picture that an answer shows by its place on the computer, made small enough for a phone.
//! The caller has already checked that the phone may read this file (`allowed_path`).

use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, RgbImage, imageops::FilterType};
use serde_json::{Value, json};
use std::{fs, path::{Path, PathBuf}, sync::Mutex, time::SystemTime};

/// Largest file, and the most memory that one picture may take when it is open.
const MAX_FILE: u64 = 40 * 1024 * 1024;
const MAX_OPEN: u64 = 256 * 1024 * 1024;
/// A long page gets narrower instead of longer.
const MAX_HEIGHT: u32 = 8000;
/// Base64 needs no escaping, so this always fits an answer.
const PIECE: usize = 600_000;

pub const WIDTHS: std::ops::RangeInclusive<u32> = 100..=2000;

#[derive(PartialEq)]
struct Key {
    path: PathBuf,
    size: u64,
    changed: Option<SystemTime>,
    width: u32,
}

/// The last one, so that its next pieces do not open the file again. The lock also keeps it to one picture at a time.
static LAST: Mutex<Option<(Key, String)>> = Mutex::new(None);

/// The pieces of a picture that a phone asks for one after another. `next`: where the following one begins.
pub fn piece(path: &Path, width: u32, offset: usize) -> Result<Value, String> {
    let about = fs::metadata(path).map_err(|_| missing())?;
    // A pipe would never end.
    if !about.is_file() {
        return Err(missing());
    }
    if about.len() > MAX_FILE {
        return Err(refused());
    }
    let key = Key { path: path.into(), size: about.len(), changed: about.modified().ok(), width };
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if last.as_ref().is_none_or(|(kept, _)| *kept != key) {
        *last = None;
        *last = Some((key, small(path, width)?));
    }
    let text = last.as_ref().map_or("", |(_, text)| text);
    let rest = text.get(offset..).filter(|rest| !rest.is_empty()).ok_or("not a valid request")?;
    let end = rest.len().min(PIECE);
    let answer = json!({ "data": rest[..end], "next": (end < rest.len()).then_some(offset + end), "size": text.len() });
    if end == rest.len() {
        *last = None;
    }
    Ok(answer)
}

/// One text for everything that the phone does not get: a different one would tell which files there are.
pub fn missing() -> String {
    tr!("Tego obrazu nie ma w folderach, które Desk pokazuje telefonowi.", "This picture is not in the folders that Desk shows to the phone.").into()
}

fn refused() -> String {
    tr!("Ten plik nie jest obrazem albo jest za duży na telefon.", "This file is not a picture or is too large for the phone.").into()
}

/// A JPEG in base64. The content says what the file is, not its name; a drawing with scripts (SVG) is none of these.
fn small(path: &Path, width: u32) -> Result<String, String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let mut reader = ImageReader::open(path).and_then(ImageReader::with_guessed_format).map_err(|_| refused())?;
    if !matches!(reader.format(), Some(ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Gif)) {
        return Err(refused());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(20_000);
    limits.max_image_height = Some(20_000);
    limits.max_alloc = Some(MAX_OPEN);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| refused())?;
    if decoder.total_bytes() > MAX_OPEN {
        return Err(refused());
    }
    let turned = decoder.orientation().map_err(|_| refused())?;
    let mut picture = DynamicImage::from_decoder(decoder).map_err(|_| refused())?;
    picture.apply_orientation(turned);
    if picture.width() > width || picture.height() > MAX_HEIGHT {
        picture = picture.resize(width, MAX_HEIGHT, FilterType::Triangle);
    }
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 82).encode_image(&on_white(picture)).map_err(|_| refused())?;
    Ok(STANDARD.encode(jpeg))
}

/// JPEG has no transparency: without a ground the clear parts would come out black.
fn on_white(picture: DynamicImage) -> RgbImage {
    if !picture.color().has_alpha() {
        return picture.into_rgb8();
    }
    let picture = picture.into_rgba8();
    RgbImage::from_fn(picture.width(), picture.height(), |x, y| {
        let [r, g, b, a] = picture.get_pixel(x, y).0.map(u32::from);
        image::Rgb([r, g, b].map(|c| ((c * a + 255 * (255 - a)) / 255) as u8))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};

    /// `LAST` is one for all: these tests must not take it from each other.
    static ALONE: Mutex<()> = Mutex::new(());

    fn whole(path: &Path, width: u32) -> RgbImage {
        let (mut text, mut at) = (String::new(), Some(0));
        while let Some(offset) = at {
            let part = piece(path, width, offset).unwrap();
            assert!(part.to_string().len() < 1_000_000);
            text.push_str(part["data"].as_str().unwrap());
            at = part["next"].as_u64().map(|n| n as usize);
            assert!(at.is_none_or(|next| next > offset));
            assert!(at.is_some() || part["size"] == text.len());
        }
        image::load_from_memory_with_format(&STANDARD.decode(text).unwrap(), ImageFormat::Jpeg).unwrap().into_rgb8()
    }

    #[test]
    fn a_picture_gets_as_wide_as_the_phone_and_comes_in_pieces() {
        let _alone = ALONE.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("noise.png");
        // Noise does not get smaller in a JPEG, so this one needs more than one piece.
        let mut seed = 1u32;
        RgbImage::from_fn(1600, 1200, |_, _| {
            image::Rgb([0; 3].map(|_: u8| { seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); (seed >> 24) as u8 }))
        }).save(&path).unwrap();
        assert!(piece(&path, 1500, 0).unwrap()["next"].is_u64());
        assert_eq!(whole(&path, 1500).dimensions(), (1500, 1125));
        assert_eq!(whole(&path, 2000).dimensions(), (1600, 1200), "it is never made larger");
        assert!(piece(&path, 1500, 90_000_000).is_err());
        // The agent wrote it anew: the pieces of the old one are not used.
        RgbImage::new(30, 20).save(&path).unwrap();
        assert_eq!(whole(&path, 1500).dimensions(), (30, 20));
    }

    #[test]
    fn what_is_clear_becomes_white() {
        let _alone = ALONE.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clear.png");
        image::RgbaImage::new(40, 40).save(&path).unwrap();
        assert!(whole(&path, 400).pixels().all(|p| p.0.iter().all(|c| *c > 250)));
    }

    #[test]
    fn only_a_real_picture_of_a_sane_size_is_opened() {
        let _alone = ALONE.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str, bytes: &[u8]| { let path = dir.path().join(name); fs::write(&path, bytes).unwrap(); path };
        for (name, bytes) in [("a.png", &b"password=1"[..]), ("a.svg", b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"), ("b.png", b""), ("c.png", b"\x89PNG\r\n\x1a\n")] {
            assert_eq!(piece(&file(name, bytes), 400, 0), Err(refused()), "{name}");
        }
        assert_eq!(piece(dir.path(), 400, 0), Err(missing()));
        assert_eq!(piece(&dir.path().join("none.png"), 400, 0), Err(missing()));
        // A small file that says it is 60000 pixels wide and high.
        let mut bomb = Vec::new();
        image::RgbaImage::new(1, 1).write_to(&mut std::io::Cursor::new(&mut bomb), ImageFormat::Gif).unwrap();
        assert!(piece(&file("one.gif", &bomb), 400, 0).is_ok());
        bomb[6..10].copy_from_slice(&[0x60, 0xea, 0x60, 0xea]);
        assert_eq!(piece(&file("bomb.gif", &bomb), 400, 0), Err(refused()));
        let large = dir.path().join("large.png");
        fs::File::create(&large).unwrap().set_len(MAX_FILE + 1).unwrap();
        assert_eq!(piece(&large, 400, 0), Err(refused()));
    }
}
