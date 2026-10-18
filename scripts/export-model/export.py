# Reproducible ONNX int8 export of the shipped detector.
#   source : fakespot-ai/roberta-base-ai-text-detection-v1 at the revision pinned in scripts/model.lock.json
#   steps  : check SHA-256 of the source weights -> optimum ONNX export (fp32) -> onnxruntime dynamic int8 (QInt8 weights)
#   output : <out>/onnx/model_quantized.onnx plus config and tokenizer files (the layout Transformers.js loads with dtype 'q8')
# Tool versions are pinned in scripts/export-model/requirements.txt.
# Run: .venv-export/bin/python -I scripts/export-model/export.py <out-dir>
#   setup: uv venv --python 3.12 .venv-export && uv pip install --python .venv-export/bin/python -r scripts/export-model/requirements.txt
import hashlib, json, os, shutil, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
LOCK = json.load(open(os.path.join(ROOT, 'scripts', 'model.lock.json')))
SRC = LOCK['source']

def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()

def main(out):
    from huggingface_hub import snapshot_download
    from onnxruntime.quantization import QuantType, quantize_dynamic

    src = snapshot_download(SRC['repo'], revision=SRC['revision'],
                            allow_patterns=['*.json', 'merges.txt', 'vocab.json', 'model.safetensors', 'LICENSE*'],
                            local_dir=os.path.join(tempfile.mkdtemp(prefix='aitm-src-'), 'hf'))
    actual = sha256(os.path.join(src, 'model.safetensors'))
    if actual != SRC['weightsSha256']:
        sys.exit(f'source weights changed: {actual} != {SRC["weightsSha256"]}')
    print('source weights ok', actual[:16], flush=True)

    work = tempfile.mkdtemp(prefix='aitm-fp32-')
    subprocess.run([os.path.join(os.path.dirname(sys.executable), 'optimum-cli'), 'export', 'onnx', '--model', src,
                    '--task', 'text-classification', work], check=True)
    os.makedirs(os.path.join(out, 'onnx'), exist_ok=True)
    int8 = os.path.join(out, 'onnx', 'model_quantized.onnx')
    quantize_dynamic(os.path.join(work, 'model.onnx'), int8, weight_type=QuantType.QInt8)
    for name in ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json', 'vocab.json', 'merges.txt']:
        shutil.copy(os.path.join(src, name), os.path.join(out, name))
    shutil.rmtree(work)
    print(json.dumps({'file': 'onnx/model_quantized.onnx', 'sha256': sha256(int8), 'size': os.path.getsize(int8)}))

if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
