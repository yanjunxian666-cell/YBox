#!/usr/bin/env python3
import argparse
from pathlib import Path

from PIL import Image


SIZES = {
    "16x16.png": 16,
    "32x32.png": 32,
    "48x48.png": 48,
    "128x128.png": 128,
    "256x256.png": 256,
    "icon.png": 512,
}
DEFAULT_SOURCE = Path(__file__).resolve().parents[1] / "src-tauri" / "icons" / "icon-source.png"


def draw_banner(icon: Image.Image, width: int, height: int) -> Image.Image:
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    mark_size = int(height * 0.88)
    mark = icon.resize((mark_size, mark_size), Image.Resampling.LANCZOS)
    image.alpha_composite(mark, ((width - mark_size) // 2, (height - mark_size) // 2))
    return image


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate YBox Tauri icons from icon-source.png using Pillow.")
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "src-tauri" / "icons")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)

    with Image.open(args.source) as raw:
        icon = raw.convert("RGBA")
    if icon.width != icon.height:
        raise SystemExit("Source icon must be a square PNG.")

    for name, size in SIZES.items():
        icon.resize((size, size), Image.Resampling.LANCZOS).save(args.output / name, optimize=True)

    draw_banner(icon, 256, 64).save(args.output / "128x32@2x.png", optimize=True)

    ico = icon.resize((256, 256), Image.Resampling.LANCZOS)
    ico.save(args.output / "icon.ico", format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

    icns_images = [icon.resize((size, size), Image.Resampling.LANCZOS) for size in (16, 32, 128, 256, 512, 1024)]
    icns_images[0].save(args.output / "icon.icns", format="ICNS", sizes=[(16, 16), (32, 32), (128, 128), (256, 256), (512, 512), (1024, 1024)])
    print(f"Generated Tauri icons in {args.output} from {args.source}")


if __name__ == "__main__":
    main()
