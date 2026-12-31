#!/usr/bin/env bash
# Uruchamiany na maszynie Linux w Google Colab przez `~/.local/bin/colab-test`.
# Pobiera llama.cpp b13749 (ubuntu-x64) i modele, mierzy 4 wątki CPU bez karty
# i wypisuje zbiorczy JSON między znacznikami @@LINUX_RESULTS_START@@ / @@LINUX_RESULTS_END@@.
set -euo pipefail

WORK=/tmp/klikanie-linux
mkdir -p "$WORK/bin" "$WORK/models/e5-small" "$WORK/results"

echo "=== Sprzęt Linux ==="
uname -a
lscpu | grep -E "Model name|CPU\(s\)|Flags" | head -6 || true
free -h || true

# 1. llama.cpp b13749 ubuntu-x64
curl -fsSL --retry 3 -o "$WORK/llama.tar.gz" \
  "https://github.com/ggml-org/llama.cpp/releases/download/b13749/llama-b13749-bin-ubuntu-x64.tar.gz"
tar xzf "$WORK/llama.tar.gz" -C "$WORK/bin" --strip-components=1
rm -f "$WORK/llama.tar.gz"
export LD_LIBRARY_PATH="$WORK/bin:${LD_LIBRARY_PATH:-}"
"$WORK/bin/llama-server" --version

# 2. onnxruntime + tokenizers w jednorazowym kontenerze Colab
pip install -q --no-cache-dir onnxruntime tokenizers numpy

dl() {
  local url="$1" out="$2"
  echo "Pobieram $(basename "$out")..."
  curl -fsSL --retry 3 -o "$out" "$url"
  ls -lh "$out"
}

MODELS="${*:-e5_small bge_reranker qwen3_17b qwen35_2b bielik_15b}"
SCRIPT="docs/badania/klikanie-model/zmierz_modele.py"
SCRIPT2="docs/badania/klikanie-model/zmierz_dwuetap.py"

ensure_e5() {
  [ -s "$WORK/models/e5-small/model_int8.onnx" ] || dl "https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/onnx/model_int8.onnx" "$WORK/models/e5-small/model_int8.onnx"
  [ -s "$WORK/models/e5-small/tokenizer.json" ] || dl "https://huggingface.co/intfloat/multilingual-e5-small/resolve/main/tokenizer.json" "$WORK/models/e5-small/tokenizer.json"
}

for m in $MODELS; do
  case "$m" in
    e5_small)
      ensure_e5
      nice -n 10 python3 -I "$SCRIPT" --model e5_small --device cpu4 --bin-dir "$WORK/bin" --models-dir "$WORK/models" --out "$WORK/results/linux_e5_small_cpu4.json"
      ;;
    bge_reranker)
      [ -s "$WORK/models/bge-reranker-v2-m3-Q4_K_M.gguf" ] || dl "https://huggingface.co/gpustack/bge-reranker-v2-m3-GGUF/resolve/main/bge-reranker-v2-m3-Q4_K_M.gguf" "$WORK/models/bge-reranker-v2-m3-Q4_K_M.gguf"
      python3 -I "$SCRIPT" --model bge_reranker --device cpu4 --bin-dir "$WORK/bin" --models-dir "$WORK/models" --out "$WORK/results/linux_bge_reranker_cpu4.json"
      ;;
    2etap_bge)
      ensure_e5
      [ -s "$WORK/models/bge-reranker-v2-m3-Q4_K_M.gguf" ] || dl "https://huggingface.co/gpustack/bge-reranker-v2-m3-GGUF/resolve/main/bge-reranker-v2-m3-Q4_K_M.gguf" "$WORK/models/bge-reranker-v2-m3-Q4_K_M.gguf"
      python3 -I -c "import sys, runpy; sys.path.insert(0, 'docs/badania/klikanie-model'); sys.argv=['$SCRIPT2','--stage2','bge_reranker','--device','cpu4','--bin-dir','$WORK/bin','--models-dir','$WORK/models','--out','$WORK/results/linux_2etap_bge_cpu4.json']; runpy.run_path('$SCRIPT2', run_name='__main__')"
      ;;
    qwen3_17b)
      [ -s "$WORK/models/Qwen3-1.7B-Q4_K_M.gguf" ] || dl "https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf" "$WORK/models/Qwen3-1.7B-Q4_K_M.gguf"
      python3 -I "$SCRIPT" --model qwen3_17b --device cpu4 --bin-dir "$WORK/bin" --models-dir "$WORK/models" --out "$WORK/results/linux_qwen3_17b_cpu4.json"
      ;;
    qwen35_2b)
      [ -s "$WORK/models/Qwen3.5-2B-Q4_K_M.gguf" ] || dl "https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf" "$WORK/models/Qwen3.5-2B-Q4_K_M.gguf"
      python3 -I "$SCRIPT" --model qwen35_2b --device cpu4 --bin-dir "$WORK/bin" --models-dir "$WORK/models" --out "$WORK/results/linux_qwen35_2b_cpu4.json"
      ;;
    2etap_qwen35)
      ensure_e5
      [ -s "$WORK/models/Qwen3.5-2B-Q4_K_M.gguf" ] || dl "https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf" "$WORK/models/Qwen3.5-2B-Q4_K_M.gguf"
      python3 -I -c "import sys, runpy; sys.path.insert(0, 'docs/badania/klikanie-model'); sys.argv=['$SCRIPT2','--stage2','qwen35_2b','--device','cpu4','--bin-dir','$WORK/bin','--models-dir','$WORK/models','--out','$WORK/results/linux_2etap_qwen35_cpu4.json']; runpy.run_path('$SCRIPT2', run_name='__main__')"
      ;;
    qwen3vl_2b)
      [ -s "$WORK/models/Qwen3VL-2B-Instruct-Q4_K_M.gguf" ] || dl "https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF/resolve/52d6c8ffea26cc873ac5ad116f8631268d7eb503/Qwen3VL-2B-Instruct-Q4_K_M.gguf" "$WORK/models/Qwen3VL-2B-Instruct-Q4_K_M.gguf"
      python3 -I "$SCRIPT" --model qwen3vl_2b --device cpu4 --bin-dir "$WORK/bin" --models-dir "$WORK/models" --out "$WORK/results/linux_qwen3vl_2b_cpu4.json"
      ;;
    2etap_qwen3vl)
      ensure_e5
      [ -s "$WORK/models/Qwen3VL-2B-Instruct-Q4_K_M.gguf" ] || dl "https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF/resolve/52d6c8ffea26cc873ac5ad116f8631268d7eb503/Qwen3VL-2B-Instruct-Q4_K_M.gguf" "$WORK/models/Qwen3VL-2B-Instruct-Q4_K_M.gguf"
      python3 -I -c "import sys, runpy; sys.path.insert(0, 'docs/badania/klikanie-model'); sys.argv=['$SCRIPT2','--stage2','qwen3vl_2b','--device','cpu4','--bin-dir','$WORK/bin','--models-dir','$WORK/models','--out','$WORK/results/linux_2etap_qwen3vl_cpu4.json']; runpy.run_path('$SCRIPT2', run_name='__main__')"
      ;;
    bielik_15b)
      [ -s "$WORK/models/Bielik-1.5B-v3.0-Instruct.Q8_0.gguf" ] || dl "https://huggingface.co/speakleash/Bielik-1.5B-v3.0-Instruct-GGUF/resolve/main/Bielik-1.5B-v3.0-Instruct.Q8_0.gguf" "$WORK/models/Bielik-1.5B-v3.0-Instruct.Q8_0.gguf"
      python3 -I "$SCRIPT" --model bielik_15b --device cpu4 --bin-dir "$WORK/bin" --models-dir "$WORK/models" --out "$WORK/results/linux_bielik_15b_cpu4.json"
      ;;
  esac
done

echo "@@LINUX_RESULTS_START@@"
python3 -I - "$WORK/results" <<'PY'
import json, sys
from pathlib import Path
out = {}
for p in sorted(Path(sys.argv[1]).glob("linux_*.json")):
    out[p.name] = json.loads(p.read_text(encoding="utf-8"))
print(json.dumps(out, ensure_ascii=False))
PY
echo "@@LINUX_RESULTS_END@@"
