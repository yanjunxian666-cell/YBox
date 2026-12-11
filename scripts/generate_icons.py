#!/usr/bin/env python3
import argparse
from pathlib import Path

from PIL import Image, ImageDraw


SIZES = {
    "32x32.png": 32,
    "128x128.png": 128,
    "128x32@2x.png": 256,
    "icon.png": 512,
}


def rounded_rectangle(draw: ImageDraw.ImageDraw, bounds, radius: int, fill: str) -> None:
    draw.rounded_rectangle(bounds, radius=radius, fill=fill)


def draw_mark(size: int) -> Image.Image:
    scale = 4
    canvas_size = size * scale
    image = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)

    margin = canvas_size * 0.035
    rounded_rectangle(
        draw,
        (margin, margin, canvas_size - margin, canvas_size - margin),
        int(canvas_size * 0.23),
        "#20252E",
    )
    rounded_rectangle(
        draw,
        (margin, margin, canvas_size - margin, canvas_size * 0.42),
        int(canvas_size * 0.23),
        "#292F39",
    )
    draw.rectangle(
        (margin, canvas_size * 0.2, canvas_size - margin, canvas_size * 0.3),
        fill="#292F39",
    )

    stroke = max(2, int(canvas_size * 0.072))
    white = "#FFFFFF"
    top = (canvas_size * 0.29, canvas_size * 0.255)
    left = (canvas_size * 0.5, canvas_size * 0.52)
    right = (canvas_size * 0.71, canvas_size * 0.255)
    bottom = (canvas_size * 0.5, canvas_size * 0.77)
    draw.line([top, left, right], fill=white, width=stroke, joint="curve")
    draw.line([left, bottom], fill=white, width=stroke)
    radius = stroke / 2
    for x, y in (top, left, right, bottom):
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=white)

    accent = "#818CF8"
    accent_radius = canvas_size * 0.033
    x = canvas_size * 0.745
    y = canvas_size * 0.72
    draw.ellipse(
        (x - accent_radius, y - accent_radius, x + accent_radius, y + accent_radius),
        fill=accent,
    )
    return image.resize((size, size), Image.Resampling.LANCZOS)


def draw_banner(width: int, height: int) -> Image.Image:
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    mark_size = int(height * 0.88)
    mark = draw_mark(mark_size)
    image.alpha_composite(mark, ((width - mark_size) // 2, (height - mark_size) // 2))
    return image


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate YBox Tauri icons using Pillow.")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "src-tauri" / "icons")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)

    icon = draw_mark(1024)
    for name, size in SIZES.items():
        icon.resize((size, size), Image.Resampling.LANCZOS).save(args.output / name, optimize=True)

    banner = draw_banner(256, 64)
    banner.save(args.output / "128x32@2x.png", optimize=True)

    ico = icon.resize((256, 256), Image.Resampling.LANCZOS)
    ico.save(args.output / "icon.ico", format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

    icns_images = [icon.resize((size, size), Image.Resampling.LANCZOS) for size in (16, 32, 128, 256, 512, 1024)]
    icns_images[0].save(args.output / "icon.icns", format="ICNS", sizes=[(16, 16), (32, 32), (128, 128), (256, 256), (512, 512), (1024, 1024)])
    print(f"Generated Tauri icons in {args.output}")


if __name__ == "__main__":
    main()
