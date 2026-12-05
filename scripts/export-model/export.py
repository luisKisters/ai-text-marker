# Reproducible ONNX export of the shipped detector.
#   source : Lukkinen/ai-text-detector, member deberta-base-rev2 (DeBERTa-v3-base, mean pooling, one logit, higher = more
#            machine-like), at the revision pinned in scripts/model.lock.json
#   graph  : encoder + mean pooling + linear head, output [human, ai] = [-(x - SHIFT) / 2, (x - SHIFT) / 2], so that
#            softmax(...)[ai] = sigmoid(x - SHIFT). SHIFT moves the scores off 1.0 (the raw logits of marked text are 9 to 11);
#            it does not change the order of scores.
#   quant  : 4-bit weight-only MatMulNBits (block 32, symmetric) for the dense layers, int8 for the embedding Gather.
#            Plain dynamic int8 (quantized activations) breaks this model: AUC 0.93 -> 0.45 on modern AI text.
#   output : <out>/onnx/model_q4.onnx plus config and tokenizer files (the layout Transformers.js loads with dtype 'q4')
# Tool versions are pinned in scripts/export-model/requirements.txt.
# Run: .venv-export/bin/python -I scripts/export-model/export.py <out-dir>
import hashlib, json, logging, os, shutil, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
LOCK = json.load(open(os.path.join(ROOT, 'scripts', 'model.lock.json')))
SRC = LOCK['source']
SHIFT = LOCK['export']['logitShift']


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def main(out):
    logging.disable(logging.INFO)
    import onnx, torch, torch.nn as nn
    from huggingface_hub import snapshot_download
    from onnxruntime.quantization import QuantType, quantize_dynamic
    from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer
    from safetensors.torch import load_file
    from transformers import AutoConfig, AutoModel

    sub = SRC['subfolder']
    snap = snapshot_download(SRC['repo'], revision=SRC['revision'], allow_patterns=[f'{sub}/*'],
                             local_dir=os.path.join(tempfile.mkdtemp(prefix='aitm-src-'), 'hf'))
    src = os.path.join(snap, sub)
    actual = sha256(os.path.join(src, 'model.safetensors'))
    if actual != SRC['weightsSha256']:
        sys.exit(f'source weights changed: {actual} != {SRC["weightsSha256"]}')
    print('source weights ok', actual[:16], flush=True)

    torch.manual_seed(0)
    cfg = AutoConfig.from_pretrained(src)
    weights = load_file(os.path.join(src, 'model.safetensors'))

    class Detector(nn.Module):
        def __init__(self):
            super().__init__()
            self.model = AutoModel.from_config(cfg)
            self.classifier = nn.Linear(cfg.hidden_size, 1)

        def forward(self, input_ids, attention_mask):
            h = self.model(input_ids=input_ids, attention_mask=attention_mask)[0]
            m = attention_mask.unsqueeze(-1).to(h.dtype)
            x = self.classifier((h * m).sum(1) / m.sum(1).clamp(min=1e-9)) - SHIFT
            return torch.cat([-x / 2, x / 2], -1)

    det = Detector()
    missing = det.load_state_dict(weights, strict=False)
    assert not [k for k in missing.missing_keys if 'position_ids' not in k] and not missing.unexpected_keys, missing
    det.eval()

    work = tempfile.mkdtemp(prefix='aitm-fp32-')
    fp32 = os.path.join(work, 'model.onnx')
    ids = torch.tensor([[1, 336, 1462, 2622, 7210, 270, 3796, 262, 4102, 261, 523, 1185, 264, 286, 609, 4569, 267, 278, 260, 2]])
    with torch.no_grad():
        torch.onnx.export(det, (ids, torch.ones_like(ids)), fp32, input_names=['input_ids', 'attention_mask'],
                          output_names=['logits'], opset_version=17, dynamo=False,
                          dynamic_axes={'input_ids': {0: 'batch', 1: 'sequence'}, 'attention_mask': {0: 'batch', 1: 'sequence'}, 'logits': {0: 'batch'}})

    q = MatMulNBitsQuantizer(onnx.load(fp32), block_size=32, bits=4, is_symmetric=True)
    q.process()
    q4 = os.path.join(work, 'q4.onnx')
    q.model.save_model_to_file(q4, use_external_data_format=False)
    os.makedirs(os.path.join(out, 'onnx'), exist_ok=True)
    final = os.path.join(out, 'onnx', 'model_q4.onnx')
    quantize_dynamic(q4, final, weight_type=QuantType.QInt8, op_types_to_quantize=['Gather'])

    config = json.load(open(os.path.join(src, 'config.json')))
    config.update(architectures=['DebertaV2ForSequenceClassification'], id2label={'0': 'Human', '1': 'AI'},
                  label2id={'Human': 0, 'AI': 1}, aitm_logit_shift=SHIFT)
    with open(os.path.join(out, 'config.json'), 'w') as f:
        json.dump(config, f, indent=2, sort_keys=True)
        f.write('\n')
    shutil.rmtree(work)
    print(json.dumps({'file': 'onnx/model_q4.onnx', 'sha256': sha256(final), 'size': os.path.getsize(final)}))


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('usage: export.py <out-dir>')
    main(sys.argv[1])
