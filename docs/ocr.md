# Local OCR

The scanner can use the PP-OCRv5 mobile text recognizer on the footer of a
perspective-corrected card. The same recognizer supports English, Japanese and
Simplified Chinese titles. OCR outputs raw text and uncalibrated confidence
scores. The scanner still needs independent visual and print evidence before
recording an exact edition.

Install or refresh the OCR model into the same local data directory used by the
scanner:

```sh
python -m pokelocal.prepare --ocr-only --data-dir /path/to/data
```

The standard preparation also builds a local printed-text index from the
[pinned CardCorpus snapshot](https://github.com/cardcorpus/pokemon-card-dataset/tree/28ee9506f4c291c3f219600c0231a0724744f6b3).
Use `--printed-text-only` in an existing data directory to prepare the OCR
models and index without rebuilding the card catalog or visual index. It
reuses the verified snapshot in `sources/cardcorpus.tar.gz` if available.

The index compares the whole title and attack or ability names read from the
card with the catalog's [printed text](https://www.cardcorpus.com/docs/reference/text).
Identical text across reprints leaves the printing unresolved. Missing text
for a potentially matching same-art printing also leaves it unresolved.
Text evidence alone on one frame does not confirm a printing.

Preparation verifies the pinned SHA-256 before making the file available.
Scanning loads the local model on CPU with ONNX Runtime. The model contains the
character dictionary. The scan does not send the card or write image crops to
disk. If the optional model is missing the scanner can still use its CardCorpus
models.

## Model and attribution

| File | Download | SHA-256 |
|---|---|---|
| `ch_PP-OCRv5_rec_mobile.onnx` (16,631,306 bytes) | [RapidAI on ModelScope, v3.10.0](https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile.onnx) | `5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5` |
| `ch_PP-OCRv5_det_mobile.onnx` (4,819,576 bytes) | [RapidAI on ModelScope, v3.10.0](https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/det/ch_PP-OCRv5_det_mobile.onnx) | `4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae` |

The ONNX file was converted from the official PaddleOCR model by RapidAI for
use with RapidOCR. The weights are copyright Baidu and the applicable
PaddleOCR rights holders. Both the upstream model weights and this conversion
are available under Apache License 2.0. See the [PaddleOCR license](https://github.com/PaddlePaddle/PaddleOCR/blob/main/LICENSE),
[RapidOCR model license and attribution notice](https://github.com/RapidAI/RapidOCR/blob/main/python/MODEL_LICENSES.md),
and [RapidOCR model registry](https://github.com/RapidAI/RapidOCR/blob/main/python/rapidocr/default_models.yaml).

On the existing low-resolution video samples, the OCR could read some titles
but did not return reliable full collector numbers. A clear view of the number
is important even when the artwork is recognizable.
