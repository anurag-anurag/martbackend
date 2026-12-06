"""Run an operator-installed TripoSR checkout with local weights and export a GLB."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from PIL import Image, ImageOps


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--background-model-dir", type=Path)
    parser.add_argument("--input", action="append", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if len(args.input) != 1:
        parser.error("TripoSR uses one photograph. Configure a multi-view engine for multiple photos.")
    checkout = Path(os.environ["TRIPOSR_DIR"]).resolve(strict=True)
    weights = Path(os.environ["TRIPOSR_WEIGHTS_DIR"]).resolve(strict=True)
    if not (weights / "model.ckpt").is_file() or not (weights / "config.yaml").is_file():
        parser.error("TripoSR model.ckpt and config.yaml must already be installed locally.")
    environment = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"}
    if args.background_model_dir:
        directory = args.background_model_dir.resolve(strict=True)
        with (directory / "u2net.onnx").open("rb") as cache:
            checksum = hashlib.file_digest(cache, "md5").hexdigest()
        if checksum != "60024c5c889badc19c04ad937298a77b":
            parser.error("The local u2net.onnx file does not match the rembg model.")
        environment["U2NET_HOME"] = str(directory)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as output:
        input_path = Path(output) / "photo.png"
        with Image.open(args.input[0]) as source:
            photo = ImageOps.exif_transpose(source).convert("RGBA")
            photo.thumbnail((1024, 1024))
            if not args.background_model_dir:
                background = Image.new("RGBA", photo.size, (128, 128, 128, 255))
                photo = Image.alpha_composite(background, photo).convert("RGB")
            photo.save(input_path)
        command = [
            sys.executable, str(checkout / "run.py"), str(input_path),
            "--pretrained-model-name-or-path", str(weights), "--output-dir", output,
            "--model-save-format", "glb", "--device", "cpu", "--mc-resolution", "160",
        ]
        if not args.background_model_dir:
            command.append("--no-remove-bg")
        subprocess.run(command, cwd=checkout, check=True, env=environment)
        shutil.copyfile(Path(output) / "0" / "mesh.glb", args.output)


if __name__ == "__main__":
    main()

