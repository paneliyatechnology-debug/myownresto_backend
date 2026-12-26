#!/usr/bin/env bash
# Ubuntu 24.04 x86_64. Install poppler-utils and util-linux on the host.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .local-ai/model/onnx .local-ai/ocr
cd .local-ai
for file in config.json tokenizer.json tokenizer_config.json onnx/model_quantized.onnx; do
  curl --retry 2 -fsSL "https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/$file" -o "model/$file"
done
echo 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193  model/onnx/model_quantized.onnx' | sha256sum -c -
mkdir -p packages
cd packages
apt-get download tesseract-ocr libtesseract5 liblept5 tesseract-ocr-eng tesseract-ocr-guj
for file in *.deb; do dpkg-deb -x "$file" ../ocr; done
