"""Downloads OpenCV Zoo YuNet & SFace ONNX weights into ML_MODELS_DIR (or data/models/)."""

import os
from pathlib import Path
import urllib.request

MODELS = {
    "face_detection_yunet_2023mar.onnx": (
        "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/"
        "face_detection_yunet_2023mar.onnx"
    ),
    "face_recognition_sface_2021dec.onnx": (
        "https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/"
        "face_recognition_sface_2021dec.onnx"
    ),
}


def main() -> None:
    env_dir = os.environ.get("ML_MODELS_DIR")
    target_dir = (
        Path(env_dir)
        if env_dir
        else Path(__file__).resolve().parent.parent / "data" / "models"
    )
    target_dir.mkdir(parents=True, exist_ok=True)
    for filename, url in MODELS.items():
        dest = target_dir / filename
        if dest.exists() and dest.stat().st_size > 100_000:
            print(f"[ok] {filename} already exists ({dest.stat().st_size} bytes)")
            continue
        print(f"[downloading] {filename} -> {dest} ...")
        urllib.request.urlretrieve(url, dest)
        size = dest.stat().st_size
        if size < 100_000:
            raise RuntimeError(f"Downloaded {filename} looks corrupt ({size} bytes)")
        print(f"[done] {filename} ({size} bytes)")


if __name__ == "__main__":
    main()
