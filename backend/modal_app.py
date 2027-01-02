"""Draws outfits with Qwen-Image-2.1-Turbo on a GPU that Modal rents out by the second.

    pip install modal
    modal run modal_app.py       # once: copies the model, 33 GB, into the Modal account
    modal deploy modal_app.py    # prints the address for MODAL_URL in .env

With nothing to draw for IDLE_S it stops, and costs nothing until the next picture. Only a proxy token of the account
opens it. It keeps no photo, and is a Server because Modal doesn't store what those are sent:
https://modal.com/docs/guide/security
"""

import io
import json
import threading
import time

import modal

# Name and version, so that neither changes by itself.
PAINTER = "Qwen/Qwen-Image-2.1-Turbo", "fc13ba1986fcb905854dc8de2f52eee395f49b5b"
CHECKER = "Falconsai/nsfw_image_detection", "96cb0d0342c7afb80cab76ecc58b265fa44da256"
SIZE = {"width": 1280, "height": 1728}   # smaller made faces smooth as plastic; larger took longer and looked the same
PHOTO = 768   # each photo is read at the size of a square this wide; 1024 took a third longer and looked the same
IDLE_S = 60
A100_USD, H100_USD = 0.0008, 0.0013   # a second, with the processor and memory beside it. https://modal.com/pricing
# A phone held near someone's face makes their head big and their legs short, and every picture copies that. Asked in
# words for better proportions, the model only drew the same body further away.
HEADS = 6.8                # how many of their own heads tall an adult is, hair included; pictures add a little
HEAD, LEGS = 0.86, 1.10    # the most the head shrinks and the legs grow: what undoes a phone held two metres away
GREY = (225, 225, 225)     # what people stand on once they are cut out

# Numbers change nothing in a prompt either: 58 kg and 92 kg gave the same body. What a tape says, in cm, as the width
# seen from the front: this much of it, and the clothes. The chest is seen with the arms beside it.
FRONT = {"chest": (.49, 4), "waist": (.36, 4), "hips": (.365, 3)}
ACROSS, BACK = .78, .82    # joint to joint for shoulders from edge to edge, and neck to waist for shoulders to hips
INSEAM, SHIN = .455, .44   # an average leg for the height, and hips to ankles for head to ankles in a usual photo

app = modal.App("clothy-buddy")
weights = modal.Volume.from_name("clothy-buddy-weights", create_if_missing=True)
image = (
    modal.Image.debian_slim(python_version="3.12")
    .uv_pip_install("torch==2.15.0", "torchvision==0.29.2", "diffusers==0.43.0", "transformers==5.22.2",
                    "accelerate==1.15.0", "pillow==13.0.0", "fastapi==0.169.1", "uvicorn==0.58.0",
                    "python-multipart==0.0.37")
    .env({"HF_XET_HIGH_PERFORMANCE": "1", "TORCH_HOME": "/weights/torch"})   # where PyTorch keeps the cutter
)


def straighten(page, joints, sure, top, bottom):
    """Someone standing, as they look from further away. `joints`: (x, y) in COCO's order, and how `sure` each is.
    Returns the same page when they already look right, or can't be measured."""
    from PIL import Image
    nose, shoulders, hips, ankles = (sum(joints[i][1] for i in ids) / len(ids) for ids in ((0,), (5, 6), (11, 12), (15, 16)))
    chin = nose + .45 * (shoulders - nose)
    head = chin - top
    if min(sure) < 3 or head <= 0 or ankles - hips < .9 * (hips - shoulders):   # cut off by the photo, or sitting
        return page
    much = min(HEADS - (bottom - top) / head, 1)
    if much < .1:
        return page

    def ease(y, start, length):
        t = min(max((y - start) / length, 0), 1)
        return t * t * (3 - 2 * t)

    def scale(y):
        """How much wider and longer the picture gets at this height, without a step anywhere."""
        small = 1 - (1 - HEAD) * much * (1 - ease(y, chin, .35 * head))
        long = (LEGS - 1) * much * ease(y, hips - head, 1.5 * head)
        return small * (1 + long / 2), small * (1 + long)

    step, middle, mesh, at = 6, joints[0][0], [], 0.0
    for y in range(0, page.height, step):
        end = min(y + step, page.height)
        below = at + scale((y + end) / 2)[1] * (end - y)
        (left, right), (left2, right2) = ((middle - middle / w, middle + (page.width - middle) / w)
                                          for w in (scale(y)[0], scale(end)[0]))
        mesh.append(((0, round(at), page.width, round(below)), (left, y, left2, end, right2, end, right, y)))
        at = below
    return page.transform((page.width, round(at)), Image.Transform.MESH, mesh, Image.Resampling.BICUBIC,
                          fillcolor=page.getpixel((0, 0)))


def to_size(page, joints, sure, body):
    """Someone in the plain clothes of their prepared photo, with the shoulders, chest, waist, hips, back and legs they
    measured. `body` is in cm. The photo is trusted: small differences stay, and no part changes by more than 15%."""
    from PIL import Image, ImageChops
    box = ImageChops.difference(page, Image.new("RGB", page.size, GREY)).convert("L").point(lambda v: 255 * (v > 3)).getbbox()
    if min(sure) < 3 or not box or not body.get("height"):
        return page
    top, bottom = box[1], box[3]
    shoulders, hips, ankles = (sum(joints[i][1] for i in ids) / 2 for ids in ((5, 6), (11, 12), (15, 16)))
    middle, torso = sum(joints[i][0] for i in (5, 6, 11, 12)) / 4, hips - shoulders
    if torso <= 0 or ankles <= hips:
        return page
    cm = (bottom - top) / (body["height"] + 2.5)   # hair

    def half(y, cloth):
        """Half the width of them there, or of their clothes between the arms."""
        def there(x):
            r, g, b = page.getpixel((x, y))
            return (r - b < 20 and min(r, g, b) > 100 if cloth else True) and max(abs(c - 225) for c in (r, g, b)) > 2
        ends = []
        for way in (-1, 1):
            x = last = round(middle)
            while 0 <= x < page.width and abs(x - last) < 8:   # over a crease or a fold
                last, x = x if there(x) else last, x + way
            ends.append(last)
        return (ends[1] - ends[0]) / 2

    def change(ratio):
        return min(max(ratio, .85), 1.15) if .6 < ratio < 1.6 and abs(ratio - 1) > .04 else 1   # further off is a mistake

    # Height on the page -> how much wider, and how far from the middle that goes: what is further out only moves along.
    stops = [(shoulders - .15 * torso, 1, 0)]
    seen = abs(joints[5][0] - joints[6][0]) / 2
    if body.get("shoulders") and seen > 4 * cm:
        stops.append((shoulders, change(ACROSS * body["shoulders"] * cm / (2 * seen)), seen))
    for part, at in (("chest", .25), ("waist", .68), ("hips", 1.05)):
        if part == "chest" and len(stops) > 1 and not body.get(part):
            continue   # it goes along with the shoulders
        y = shoulders + at * torso
        seen = sorted(half(round(y) + d, part != "chest") for d in (-8, -4, 0, 4, 8))[2]
        share, clothes = FRONT[part]
        ratio = (share * body[part] + clothes) * cm / (2 * seen) if body.get(part) and seen > 4 * cm else 1
        stops.append((y, change(ratio), seen))
    stops.append((ankles, 1, stops[-1][2]))
    taller = change(body["back"] / BACK * cm / torso) if body.get("back") else 1   # the trunk
    longer = 1
    if body.get("inseam"):
        share = SHIN * body["inseam"] / body["height"] / INSEAM
        longer = min(max(share * (hips - top + (taller - 1) * torso) / ((1 - share) * (ankles - hips)), .9), 1.15)
    if longer == taller == 1 and all(wider == 1 for _, wider, _ in stops):
        return page

    def ease(t):
        t = min(max(t, 0), 1)
        return t * t * (3 - 2 * t)

    def across(y):
        for (y1, *a), (y2, *b) in zip(stops, stops[1:]):
            if y <= y2:
                return [p + (q - p) * ease((y - y1) / (y2 - y1)) for p, q in zip(a, b)]
        return stops[-1][1:]

    step, mesh, at = 6, [], 0.0
    for y in range(0, page.height, step):
        end = min(y + step, page.height)
        legs = ease((y - hips + .3 * torso) / (.6 * torso))
        trunk = ease((y - shoulders + .1 * torso) / (.2 * torso)) * (1 - legs)
        below = at + (1 + (longer - 1) * legs + (taller - 1) * trunk) * (end - y)
        wider, far = across((y + end) / 2)
        left, right = round(middle - far * wider), round(middle + far * wider)
        moved = far * (wider - 1)
        for x1, x2, from1, from2 in ((0, left, moved, middle - far), (left, right, middle - far, middle + far),
                                     (right, page.width, middle + far, page.width - moved)):
            if x2 > x1:
                mesh.append(((x1, round(at), x2, round(below)), (from1, y, from1, end, from2, end, from2, y)))
        at = below
    return page.transform((page.width, round(at)), Image.Transform.MESH, mesh, Image.Resampling.BICUBIC, fillcolor=GREY)


# What is asked about a finished picture. Given the whole list, the model that looks said all was well with the shirt on top
# of the sweater; asked one closed question at a time, it was right about every mistake we had.
LETTER = " Answer with the letter only."
SHADE = "Light and shade may change its colour a little, and part of it may be hidden. A: yes. B: no, it is missing, or a piece of "
WORN = ("Look at the clothes in this picture. Is this person wearing a piece like this: {}? " + SHADE + "clearly another kind or "
        "colour is there instead. C: it can't be seen, because their other clothes cover the place where it would be." + LETTER)
BESIDE = ("Image 1 shows one piece: {}. Is the person in image 2 wearing it? " + SHADE + "clearly another kind or colour is there "
          "instead." + LETTER)
SMALL = ("Is this person wearing or carrying a piece like this: {}? It may be small, and its colour may differ. A: yes. B: no. "
         "C: it can't be seen, because their other clothes cover the place where it would be." + LETTER)
UNDER = ("Look at the clothes in this picture. Under their other clothes, is this person wearing a piece like this: {}? Only a "
         "little of it may show, such as its collar or hem. A: yes. B: no, what shows there is of another kind or colour. C: "
         "nothing shows there." + LETTER)
OUTSIDE = ("On the upper body this person wears two pieces: A: {}. B: {}. Which one is on the outside, covering the other?" + LETTER)
SLEEVES = ("Look at the sleeves of the {} in this picture, and not at those of any other piece. A: they are long, or pushed up. "
           "B: they are short. C: it has none, like a vest. D: that can't be seen, because another piece covers them." + LETTER)


LAYERS = ("How many tops and jackets does this person wear on the upper body, one under the other? Count each piece of which "
          "something shows. A: one. B: two. C: three. D: four." + LETTER)
UPPER = "top", "outerwear", "onepiece"


def amiss(worn, ask):
    """What a picture shows wrong, as [number of the piece, what]: "missing", "over" the one it goes under, without its
    "sleeves", or with something "extra" under it.
    `worn` has each piece's name, its kind, and the number of the piece over it or 0. `ask(question)` gives the letter
    answered about the picture, `ask(question, n)` about the photo of piece n, and with `beside` about both."""
    def nowhere(n):   # a second look, or white shoes on a white floor are drawn again for nothing
        return ask(BESIDE.format(worn[n - 1]["name"]), n, beside=True) == "B"

    wrong, layers = {}, [n for n, piece in enumerate(worn, 1) if piece["kind"] in UPPER]
    for n, piece in enumerate(worn, 1):
        name, upper = piece["name"], piece["kind"] in UPPER
        if piece["under"]:
            continue
        if ask((SMALL if piece["kind"] == "accessory" else WORN).format(name)) == "B":
            # Perhaps nobody said that it goes under another, or it went there by mistake, which is asked below.
            if not (upper and len(layers) > 1 and ask(UNDER.format(name)) == "A") and nowhere(n):
                wrong[n] = "missing"
        elif upper:
            question = SLEEVES.format(name)
            if ask(question) == "C" and ask(question, n) in "AB":
                wrong[n] = "sleeves"
    for n, piece in enumerate(worn, 1):
        if piece["under"] and wrong.get(piece["under"]) != "missing":
            if ask(OUTSIDE.format(piece["name"], worn[piece["under"] - 1]["name"])) == "A":
                wrong[n] = "over"
            elif ask(UNDER.format(piece["name"])) == "B" and nowhere(n):
                wrong[n] = "missing"
    if layers and "ABCD".index(ask(LAYERS)) >= len(layers):
        over = {piece["under"] for piece in worn}
        wrong.setdefault(next((n for n in layers if n not in over), layers[0]), "extra")
    return [[n, what] for n, what in sorted(wrong.items())]


@app.function(image=image, volumes={"/weights": weights}, timeout=3600, cpu=2)
def copy_models():
    from huggingface_hub import snapshot_download
    from torchvision.models.detection import KeypointRCNN_ResNet50_FPN_Weights
    from torchvision.models.segmentation import DeepLabV3_ResNet101_Weights
    DeepLabV3_ResNet101_Weights.COCO_WITH_VOC_LABELS_V1.get_state_dict()
    KeypointRCNN_ResNet50_FPN_Weights.COCO_V1.get_state_dict()
    for name, version in (PAINTER, CHECKER):
        snapshot_download(name, revision=version, local_dir=f"/weights/{name}",
                          ignore_patterns=["assets/*", "*.pt", "*.bin"])


@app.local_entrypoint()
def main():
    copy_models.remote()


# The model, and what it remembers of nine photos while drawing, take about 55 GB. The H100 costs more, and is only for
# when no A100 is free. Never two at once, so the bill can't multiply.
@app.server(image=image, gpu=["A100-80GB", "H100"], volumes={"/weights": weights}, startup_timeout=600,
            scaledown_window=IDLE_S, max_containers=1)
class Studio:
    @modal.enter()
    def start(self):
        self.unpaid_from = time.time() - IDLE_S   # the quiet minute before it stops costs money too
        import torch
        import uvicorn
        from diffusers import QwenImage21Pipeline
        from torchvision.models.detection import KeypointRCNN_ResNet50_FPN_Weights, keypointrcnn_resnet50_fpn
        from torchvision.models.segmentation import DeepLabV3_ResNet101_Weights, deeplabv3_resnet101
        from transformers import pipeline

        self.usd = A100_USD if "A100" in torch.cuda.get_device_name() else H100_USD
        self.painter = QwenImage21Pipeline.from_pretrained(f"/weights/{PAINTER[0]}", dtype=torch.bfloat16,
                                                           device_map="cuda")
        self.painter.set_progress_bar_config(disable=True)
        cutter = DeepLabV3_ResNet101_Weights.COCO_WITH_VOC_LABELS_V1
        self.cutter, self.for_cutter = deeplabv3_resnet101(weights=cutter).eval().cuda(), cutter.transforms()
        self.joints = keypointrcnn_resnet50_fpn(weights=KeypointRCNN_ResNet50_FPN_Weights.COCO_V1).eval().cuda()
        self.checker = pipeline("image-classification", model=f"/weights/{CHECKER[0]}", device="cuda")
        threading.Thread(target=uvicorn.run, args=(self.web(),), kwargs={"host": "0.0.0.0", "port": 8000},
                         daemon=True).start()

    def find(self, page):
        """Where the likeliest person's joints are, and how sure each is, or None."""
        import torch
        from torchvision.transforms.functional import to_tensor
        with torch.no_grad():
            found = self.joints([to_tensor(page).cuda()])[0]
        return (found["keypoints"][0][:, :2].tolist(), found["keypoints_scores"][0].tolist()) if len(found["scores"]) else None

    def alone(self, photo, body):
        """The person on plain grey, with space around them and natural proportions, theirs if they measured them. Pictures kept the room of the photo
        instead of the place asked for, and copied the pose, forgetting a bag, of someone who filled it."""
        import torch
        from PIL import Image
        with torch.no_grad():
            seen = self.cutter(self.for_cutter(photo)[None].cuda())["out"].softmax(1)[0, 15]   # 15 is "person"
        # Only what is surely them: a faint rim of the room was drawn as fur along their legs.
        mask = Image.fromarray((seen * 255).byte().cpu().numpy()).resize(photo.size).point(lambda v: min(max(v - 128, 0) * 4, 255))
        left, top, right, bottom = mask.point(lambda v: 255 * (v > 127)).getbbox() or (0, 0, 0, 0)
        if bottom - top < photo.height / 5:   # nobody found
            return photo
        edge = photo.height // 50
        cut = Image.composite(photo, Image.new("RGB", photo.size, GREY), mask).crop(
            (max(left - edge, 0), max(top - edge, 0), min(right + edge, photo.width), min(bottom + edge, photo.height)))
        page = Image.new("RGB", (round(max(cut.width, cut.height / 2) * 1.35), round(cut.height * 1.35)), GREY)
        page.paste(cut, ((page.width - cut.width) // 2, (page.height - cut.height) // 2))
        above = (page.height - cut.height) // 2 - max(top - edge, 0)   # from the photo's rows to the page's
        if found := self.find(page):
            page = straighten(page, *found, top + above, bottom + above)
        if body and (found := self.find(page)):
            page = to_size(page, *found, body)
        return page

    def read(self, pictures, question):
        """The letter answered by the model that reads the prompts here, which can also see."""
        import torch
        reader, small = self.painter.processor, [picture.copy() for picture in pictures]
        for picture in small:
            picture.thumbnail((768, 1037))
        said = [{"role": "user", "content": [*({"type": "image", "image": picture} for picture in small),
                                             {"type": "text", "text": question}]}]
        with torch.no_grad():
            last = self.painter.text_encoder(**reader.apply_chat_template(
                said, add_generation_prompt=True, tokenize=True, return_dict=True, return_tensors="pt").to("cuda"),
                logits_to_keep=1).logits[0, -1]
        return max("ABCD", key=lambda letter: last[reader.tokenizer.convert_tokens_to_ids(letter)].item())

    def draw(self, photos: list[bytes], prompt: str, person: bool, body: dict, worn: list[dict]) -> tuple[bytes | None, list]:
        """A JPEG, or None when it shows nudity: this model has no filter of its own. And what is wrong with it."""
        from PIL import Image
        photos = [Image.open(io.BytesIO(p)).convert("RGB") for p in photos]
        if person:
            photos[0] = self.alone(photos[0], body)
        picture = self.painter(prompt=prompt, image=photos, output_resolution=PHOTO, **SIZE).images[0].convert("RGB")
        if self.checker(picture)[0]["label"] != "normal":   # the likelier of its two labels comes first
            return None, []

        def ask(question, n=0, beside=False):
            return self.read([*([photos[n - 1 + person]] if n else []), *([picture] if beside or not n else [])], question)

        try:
            wrong = amiss(worn, ask)
        except Exception as exc:   # an extra: without it the picture is shown as it is
            print("not checked:", type(exc).__name__, exc)
            wrong = []
        out = io.BytesIO()
        picture.save(out, "JPEG", quality=92)
        return out.getvalue(), wrong

    def web(self):
        from fastapi import FastAPI, File, Form, Response
        web, one_at_a_time = FastAPI(), threading.Lock()

        @web.get("/")
        def awake():
            return "ready"

        @web.post("/")
        def picture(prompt: str = Form(), images: list[bytes] = File(), person: bool = Form(False), body: str = Form(""),
                    worn: str = Form("[]")):
            with one_at_a_time:
                drawn, wrong = self.draw(images, prompt, person, json.loads(body or "{}"), json.loads(worn))
                now = time.time()
                usd, self.unpaid_from = (now - self.unpaid_from) * self.usd, now
            # What the GPU cost since the last picture, for the app's own spend cap.
            return Response(drawn, 200 if drawn else 204, {"X-Usd": f"{usd:.4f}", "X-Wrong": json.dumps(wrong)}, "image/jpeg")

        return web
