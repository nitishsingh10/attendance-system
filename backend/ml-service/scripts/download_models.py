"""Downloads OpenCV Zoo YuNet & SFace ONNX weights into backend/ml-service/data/models/."""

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
    target_dir = Path(__file__).resolve().parent.parent / "data" / "models"
    target_dir.mkdir(parents=True, exist_ok=True)
    for filename, url in MODELS.items():
        dest = target_dir / filename
        if dest.exists():
            print(f"[ok] {filename} already exists ({dest.stat().st_size} bytes)")
            continue
        print(f"[downloading] {filename} ...")
        urllib.request.urlretrieve(url, dest)
        print(f"[done] {filename} ({dest.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
