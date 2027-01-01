"""Photos on their way to a model: made smaller, cut down to one garment, or put on one sheet.
None of them is kept."""

import io

from PIL import Image, ImageOps

Photo = tuple[bytes, str]   # its bytes and MIME type
MIN_CUT = 96   # px on the longer side: less is a wrong box, or too small to draw from


def _open(data: bytes) -> Image.Image:
    return ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")


def _jpeg(img: Image.Image) -> Photo:
    out = io.BytesIO()
    img.save(out, "JPEG", quality=92)
    return out.getvalue(), "image/jpeg"


def shrink(data: bytes, longest: int) -> Photo:
    img = _open(data)
    img.thumbnail((longest, longest))
    return _jpeg(img)


def cut_out(photo: Photo, box: list[int]) -> Photo:
    """Only what is inside the box: [ymin, xmin, ymax, xmax], each 0 to 1000. The whole photo when that
    can't be right."""
    if len(box) != 4:
        return photo
    img = _open(photo[0])
    top, left, bottom, right = (min(max(v, 0), 1000) for v in box)
    x1, x2 = left * img.width // 1000, right * img.width // 1000
    y1, y2 = top * img.height // 1000, bottom * img.height // 1000
    w, h = x2 - x1, y2 - y1
    if min(w, h) < 8 or max(w, h) < MIN_CUT:
        return photo
    # A belt is a thin strip, which image models take badly: it gets white around it.
    frame = Image.new("RGB", (max(w, h // 2), max(h, w // 2)), "white")
    frame.paste(img.crop((x1, y1, x2, y2)), ((frame.width - w) // 2, (frame.height - h) // 2))
    return _jpeg(frame)


def all_in(data: bytes) -> bool:
    """Whether nobody is cut off by the edge of a picture on a plain background."""
    img = _open(data).resize((60, 80))
    rim = [img.getpixel((x, y)) for x in range(60) for y in range(80) if x in (0, 59) or y in (0, 79)]
    return max(max(channel) - min(channel) for channel in zip(*rim)) < 40   # 2 to 4 when whole, 91 when cut off


def sheet(photos: list[Photo]) -> Photo:
    """Several photos as one, two per row, so none is left out."""
    tile, cols = 256, 2
    page = Image.new("RGB", (tile * cols, tile * -(-len(photos) // cols)), "white")
    for n, (data, _) in enumerate(photos):
        img = _open(data)
        img.thumbnail((tile, tile))
        page.paste(img, ((n % cols) * tile + (tile - img.width) // 2, (n // cols) * tile + (tile - img.height) // 2))
    return _jpeg(page)
